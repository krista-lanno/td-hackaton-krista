import { Engine } from '../core/engine';
import { gapPolicyFor, type GapPolicy } from '../core/integrity';
import { TF_MS, TIMEFRAMES, type Tick, type Timeframe } from '../core/types';
import type { FeedAdapter, StatusEvent } from '../adapters/feed';
import type { FaultInjector } from '../adapters/fault-injector';
import { validateAnnotation, type Annotation, type AnnotationInput } from '../core/annotations';
import { EventBus } from './events';
import { apiCandle } from './shape';
import { isoTime, formatDuration, formatPct } from '../core/format';
import { classifyGap } from '../core/integrity';

export interface FeedGroup { id: string; kind: 'live' | 'simulated'; feed: FeedAdapter; symbols: string[]; /** Server-side fault injection point (wraps the feed, upstream of the hub). */ faults?: FaultInjector }
export interface ViewReport {
  symbol: string; tf: Timeframe; fromT: number; toT: number; bars: number;
  crosshair: { t: number; price: number } | null; state: string; counters?: Record<string, number>;
}
export interface ClientConn { id: string; send(msg: unknown): void; subs: Set<string>; view: (ViewReport & { at: number }) | null; connectedAt: number }
export type Log = (msg: string) => void;

export { gapPolicyFor };

/**
 * Owns the single upstream subscription per feed, one Engine per symbol (same core as the browser), history cache,
 * reconnect backfill, and fan-out to browsers. Browsers never trigger upstream calls except bounded, cached history loads.
 */
export class Hub {
  readonly engines = new Map<string, Engine>();
  readonly groupOf = new Map<string, FeedGroup>();
  readonly clients = new Set<ClientConn>();
  readonly status = new Map<string, StatusEvent>();
  readonly lastTick = new Map<string, { price: number; ts: number }>();
  readonly events: EventBus;
  /** Fault injection guard: a drop or skip silences the stream for everyone, so only one may run at a time. */
  faultBusyUntil = 0; faultBusyWhat = '';
  /** A drop or skip keeps the guard closed for at least this long, however short it was asked to be (each drop costs REST credits to backfill). */
  faultMinGapMs = 10_000;
  /** At most this many drops or skips per 10 minutes across ALL clients (shared vendor credits do not care how many IPs ask). */
  faultBudget = 6; faultStarts: number[] = [];
  private sweeper: ReturnType<typeof setInterval> | null = null;
  private loaded = new Map<string, Promise<void>>();
  private windowStart = new Map<string, number>();
  private offs: Array<() => void> = [];
  private seq = 0;

  constructor(readonly groups: FeedGroup[], private readonly log: Log = () => {}, private readonly now: () => number = Date.now, readonly historyLimit = 1000) {
    this.events = new EventBus(now);
    for (const g of groups) for (const s of g.symbols) {
      this.engines.set(s, new Engine(s, { gapPolicy: gapPolicyFor(s, g.kind), clock: now }));
      this.groupOf.set(s, g);
    }
  }

  start(): void {
    this.sweeper = setInterval(() => this.sweepAnnotations(), 2000); this.sweeper.unref?.();
    for (const g of this.groups) {
      this.offs.push(g.feed.onTick((t) => this.onTick(t)), g.feed.onStatus((s) => this.onStatus(g, s)));
      g.feed.connect(); g.feed.subscribe(g.symbols);
    }
  }
  stop(): void { if (this.sweeper) clearInterval(this.sweeper); this.sweeper = null; for (const t of this.viewTimers.values()) clearTimeout(t); this.viewTimers.clear(); for (const o of this.offs) o(); this.offs = []; for (const g of this.groups) g.feed.close(); for (const c of [...this.clients]) this.clients.delete(c); }

  /** Tell everyone a fault was injected (so it is never mistaken for a real outage) and keep it in the log. */
  noteFault(symbol: string, action: string, detail: string): void {
    this.log(`fault injected: ${action} on ${symbol}`);
    for (const c of this.clients) c.send({ type: 'fault', symbol, action, detail, at: this.now() });
  }

  private onTick(t: Tick): void {
    const e = this.engines.get(t.symbol); if (!e) return;
    const res = e.push(t);
    this.lastTick.set(t.symbol, { price: t.price, ts: t.ts });
    this.emitBarEvents(e, res.results);
    this.broadcast(t.symbol, { type: 'tick', symbol: t.symbol, ts: t.ts, price: t.price, volume: t.volume ?? 0 });
  }

  /** A new bar appended means the previous one just closed; a jump of more than one bucket means bars are missing. */
  private emitBarEvents(e: Engine, results: Array<{ tf: Timeframe; op: string; index: number }>): void {
    for (const r of results) {
      if (r.op !== 'append') continue;
      const st = e.stores[r.tf], i = st.length - 1; if (i < 1 || r.index !== i) continue;
      const prev = i - 1, c = apiCandle(st, prev);
      this.events.emit('bar_closed', { symbol: e.symbol, timeframe: r.tf, summary: `${e.symbol} ${r.tf} bar ${c.time} closed: O ${c.open} H ${c.high} L ${c.low} C ${c.close}${c.provenance.confidence === 'reduced' ? ' (reduced confidence: patched, backfilled or late ticks)' : ''}.`, data: { bar: c } });
      const d = st.time(i) - st.time(prev);
      if (d > st.tfMs) {
        const g = classifyGap({ fromT: st.time(prev) + st.tfMs, toT: st.time(i), missingBars: Math.round(d / st.tfMs) - 1 }, st.tfMs, e.gapPolicy);
        this.events.emit('gap_detected', { symbol: e.symbol, timeframe: r.tf, summary: g.kind === 'missing' ? `${e.symbol} ${r.tf}: ${g.missingBars} bar(s) missing between ${isoTime(g.fromT)} and ${isoTime(g.toT - st.tfMs)}. This is a data problem, not a market closure.` : `${e.symbol} ${r.tf}: ${g.missingBars} bar(s) skipped, classified as a market closure.`, data: { from: isoTime(g.fromT), to: isoTime(g.toT - st.tfMs), missing_bars: g.missingBars, kind: g.kind } });
      }
    }
  }

  private onStatus(g: FeedGroup, s: StatusEvent): void {
    const prev = this.status.get(g.id); this.status.set(g.id, s);
    for (const sym of g.symbols) this.engines.get(sym)!.noteStatus(s);
    for (const c of this.clients) c.send({ type: 'status', feed: g.id, status: s.status, at: s.at, detail: s.detail });
    if (s.status === 'reconnecting' && !this.windowStart.has(g.id)) { this.windowStart.set(g.id, s.at); this.events.emit('feed_disconnected', { summary: `Feed ${g.id} disconnected${s.detail ? ` (${s.detail})` : ''}. Data for ${g.symbols.join(', ')} is stale until it reconnects.`, data: { feed: g.id, symbols: g.symbols, detail: s.detail ?? null } }); }
    if (s.status === 'live' && this.windowStart.has(g.id) && prev?.status !== 'live') { const from = this.windowStart.get(g.id)!; this.windowStart.delete(g.id); this.events.emit('reconnected', { summary: `Feed ${g.id} reconnected after ${formatDuration(s.at - from)}. A REST backfill of the lost window has started; bars it fills in are marked source=backfill, confidence=reduced.`, data: { feed: g.id, symbols: g.symbols, window_start: isoTime(from), window_end: isoTime(s.at), duration_ms: s.at - from, backfill: 'started' } }); void this.backfill(g, from); }
  }

  /** After a reconnect: re-fetch the lost window for every history we already hold, merge, tell the browsers to resync. */
  private async backfill(g: FeedGroup, since: number): Promise<void> {
    for (const key of [...this.loaded.keys()]) {
      const [symbol, tf] = key.split('|') as [string, Timeframe];
      if (this.groupOf.get(symbol) !== g) continue;
      try {
        const bars = await g.feed.history(symbol, tf, { from: since - 2 * TF_MS[tf], limit: this.historyLimit });
        this.engines.get(symbol)!.setHistory(tf, bars, true);
        for (const c of this.clients) if (c.subs.has(symbol)) c.send({ type: 'resync', symbol, tf, from: since - 2 * TF_MS[tf] });
      } catch (e) { this.log(`backfill ${symbol} ${tf} failed: ${(e as Error).message}`); }
    }
  }

  /** Single-flight, cached per symbol/timeframe; failures are not cached so the next request retries. */
  ensureHistory(symbol: string, tf: Timeframe): Promise<void> {
    const key = `${symbol}|${tf}`; const hit = this.loaded.get(key); if (hit) return hit;
    const g = this.groupOf.get(symbol); if (!g) return Promise.reject(new Error('unknown symbol'));
    const p = g.feed.history(symbol, tf, { limit: this.historyLimit }).then((bars) => { this.engines.get(symbol)!.setHistory(tf, bars); });
    this.loaded.set(key, p);
    p.catch((e) => { this.loaded.delete(key); this.log(`history ${symbol} ${tf} failed: ${(e as Error).message}`); });
    return p;
  }

  addClient(send: (m: unknown) => void): ClientConn {
    const c: ClientConn = { id: `c${++this.seq}`, send, subs: new Set(), view: null, connectedAt: this.now() };
    this.clients.add(c);
    c.send({ type: 'hello', client: c.id, serverTime: this.now(), timeframes: TIMEFRAMES, symbols: this.symbolList(), status: [...this.status].map(([feed, s]) => ({ feed, status: s.status, at: s.at, detail: s.detail })) });
    return c;
  }
  removeClient(c: ClientConn): void { this.clients.delete(c); const t = this.viewTimers.get(c.id); if (t) clearTimeout(t); this.viewTimers.delete(c.id); this.lastViewSig.delete(c.id); }

  subscribe(c: ClientConn, symbol: string): boolean {
    if (!this.engines.has(symbol)) return false;
    c.subs.add(symbol);
    c.send({ type: 'annotations', symbol, list: this.engines.get(symbol)!.annotations.list() });
    return true;
  }

  symbolList() { return [...this.groupOf].map(([symbol, g]) => ({ symbol, feed: g.id, kind: g.kind })); }

  broadcast(symbol: string, msg: unknown): void { for (const c of this.clients) if (c.subs.has(symbol)) c.send(msg); }

  addAnnotation(symbol: string, input: AnnotationInput): Annotation | null {
    const e = this.engines.get(symbol); if (!e) return null;
    const a = e.annotations.add(input); this.broadcast(symbol, { type: 'annotation', op: 'add', symbol, a }); return a;
  }
  removeAnnotation(symbol: string, id: string): boolean {
    const e = this.engines.get(symbol); if (!e || !e.annotations.remove(id)) return false;
    this.broadcast(symbol, { type: 'annotation', op: 'remove', symbol, id }); return true;
  }
  /** Browser-originated removal: only human annotations. Agent annotations are managed with the bearer token over REST. */
  removeHumanAnnotation(symbol: string, id: string): boolean {
    const a = this.engines.get(symbol)?.annotations.list().find((x) => x.id === id);
    return !!a && a.source.type === 'human' && this.removeAnnotation(symbol, id);
  }
  /** Human-originated annotation from a browser (validated, forced source=human). */
  humanAnnotation(symbol: string, body: unknown): Annotation | null {
    const v = validateAnnotation(body, { type: 'human', name: 'you' }); if (!v.ok) return null;
    const a = this.addAnnotation(symbol, v.value);
    if (a && a.kind === 'measure') {
      // Anyone can open a WebSocket, so nothing free-form from the browser may reach an agent as text: only finite numbers from meta
      // go through, and the label/summary are rebuilt here from those numbers instead of echoing the client's string.
      const nums: Record<string, number> = {}; for (const [k, v] of Object.entries(a.meta ?? {})) if (typeof v === 'number') nums[k] = v;
      const label = typeof nums.change_pct === 'number' && typeof nums.bars === 'number' ? `${nums.change_pct >= 0 ? '+' : ''}${nums.change_pct.toFixed(2)}% over ${nums.bars} bars` : 'a range';
      this.events.emit('user_measured', { symbol, summary: `The user measured ${symbol}: ${label}. Their selection runs ${isoTime(a.t1)} to ${isoTime(a.t2 ?? a.t1)}.`, data: { ...nums, annotation_id: a.id, t1: isoTime(a.t1), p1: a.p1, t2: isoTime(a.t2 ?? a.t1), p2: a.p2 ?? a.p1, label } });
    }
    return a;
  }

  /** Remove annotations whose expiry passed and tell every chart. */
  sweepAnnotations(now: number = this.now()): void {
    for (const [symbol, e] of this.engines) for (const id of e.annotations.sweep(now)) this.broadcast(symbol, { type: 'annotation', op: 'remove', symbol, id });
  }

  /** A browser reported what it is looking at. Stored for GET /api/view, and, debounced per client, announced to agents. */
  private viewTimers = new Map<string, ReturnType<typeof setTimeout>>(); private lastViewSig = new Map<string, string>();
  noteView(c: ClientConn): void {
    const v = c.view; if (!v) return;
    const sig = `${v.symbol}|${v.tf}|${Math.round(v.fromT / 1000)}|${Math.round(v.toT / 1000)}`;
    if (sig === this.lastViewSig.get(c.id)) return; // crosshair-only movement is not a viewport change
    const t = this.viewTimers.get(c.id); if (t) clearTimeout(t);
    this.viewTimers.set(c.id, setTimeout(() => {
      this.viewTimers.delete(c.id); const w = c.view; if (!w || !this.clients.has(c)) return;
      const s2 = `${w.symbol}|${w.tf}|${Math.round(w.fromT / 1000)}|${Math.round(w.toT / 1000)}`; this.lastViewSig.set(c.id, s2);
      this.events.emit('viewport_changed', { symbol: w.symbol, timeframe: w.tf, summary: `The user is now looking at ${w.symbol} ${w.tf}, ${isoTime(w.fromT)} to ${isoTime(w.toT)} (${w.bars} bars).`, data: { from: isoTime(w.fromT), to: isoTime(w.toT), bars: w.bars, state: w.state } });
    }, 400));
  }
}
