import { Engine } from '../core/engine';
import { gapPolicyFor, type GapPolicy } from '../core/integrity';
import { TF_MS, TIMEFRAMES, type Tick, type Timeframe } from '../core/types';
import type { FeedAdapter, StatusEvent } from '../adapters/feed';
import type { FaultInjector } from '../adapters/fault-injector';
import { validateAnnotation, type Annotation, type AnnotationInput } from '../core/annotations';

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
  private loaded = new Map<string, Promise<void>>();
  private windowStart = new Map<string, number>();
  private offs: Array<() => void> = [];
  private seq = 0;

  constructor(readonly groups: FeedGroup[], private readonly log: Log = () => {}, private readonly now: () => number = Date.now, readonly historyLimit = 1000) {
    for (const g of groups) for (const s of g.symbols) {
      this.engines.set(s, new Engine(s, { gapPolicy: gapPolicyFor(s, g.kind), clock: now }));
      this.groupOf.set(s, g);
    }
  }

  start(): void {
    for (const g of this.groups) {
      this.offs.push(g.feed.onTick((t) => this.onTick(t)), g.feed.onStatus((s) => this.onStatus(g, s)));
      g.feed.connect(); g.feed.subscribe(g.symbols);
    }
  }
  stop(): void { for (const o of this.offs) o(); this.offs = []; for (const g of this.groups) g.feed.close(); for (const c of [...this.clients]) this.clients.delete(c); }

  /** Tell everyone a fault was injected (so it is never mistaken for a real outage) and keep it in the log. */
  noteFault(symbol: string, action: string, detail: string): void {
    this.log(`fault injected: ${action} on ${symbol}`);
    for (const c of this.clients) c.send({ type: 'fault', symbol, action, detail, at: this.now() });
  }

  private onTick(t: Tick): void {
    const e = this.engines.get(t.symbol); if (!e) return;
    e.push(t);
    this.lastTick.set(t.symbol, { price: t.price, ts: t.ts });
    this.broadcast(t.symbol, { type: 'tick', symbol: t.symbol, ts: t.ts, price: t.price, volume: t.volume ?? 0 });
  }

  private onStatus(g: FeedGroup, s: StatusEvent): void {
    const prev = this.status.get(g.id); this.status.set(g.id, s);
    for (const sym of g.symbols) this.engines.get(sym)!.noteStatus(s);
    for (const c of this.clients) c.send({ type: 'status', feed: g.id, status: s.status, at: s.at, detail: s.detail });
    if (s.status === 'reconnecting' && !this.windowStart.has(g.id)) this.windowStart.set(g.id, s.at);
    if (s.status === 'live' && this.windowStart.has(g.id) && prev?.status !== 'live') { const from = this.windowStart.get(g.id)!; this.windowStart.delete(g.id); void this.backfill(g, from); }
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
  removeClient(c: ClientConn): void { this.clients.delete(c); }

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
  /** Human-originated annotation from a browser (validated, forced source=human). */
  humanAnnotation(symbol: string, body: unknown): Annotation | null {
    const v = validateAnnotation(body, { type: 'human', name: 'you' }); if (!v.ok) return null;
    return this.addAnnotation(symbol, v.value);
  }
}
