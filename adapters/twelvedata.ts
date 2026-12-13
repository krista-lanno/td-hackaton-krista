import type { Bar, Tick, Timeframe } from '../core/types';
import type { FeedAdapter, StatusEvent } from './feed';

// Contract (twelvedata.com docs): wss://ws.twelvedata.com/v1/quotes/price?apikey=KEY, {"action":"subscribe","params":{"symbols":"A,B"}},
// {"action":"heartbeat"} every 10 s, events {event:"price", symbol, timestamp (unix s), price, day_volume?}, {event:"subscribe-status", success[], fails[]}.
// REST: GET /time_series?symbol&interval&outputsize(<=5000)&start_date&end_date&timezone=UTC -> {meta, values:[{datetime,open,high,low,close,volume}], status}
// Errors: {code, message, status:"error"}. 1 API credit per symbol per call; WS costs 1 WS credit per symbol (separate pool).
// Everything the official task message may change (URL, auth, message shape, symbols) is isolated in this file.

const INTERVAL: Record<Timeframe, string> = { '1m': '1min', '5m': '5min', '15m': '15min', '1h': '1h', '1d': '1day' };

export interface TDOptions {
  apiKey: string;
  wsUrl?: string; restUrl?: string;
  WebSocketImpl?: new (url: string) => WebSocketLike;
  fetchImpl?: typeof fetch;
  now?: () => number; random?: () => number;
  /** Plan limit for REST, API credits per minute (Basic = 8). */
  creditsPerMin?: number;
  heartbeatMs?: number; silenceMs?: number; backoffBaseMs?: number; backoffMaxMs?: number;
}
export interface WebSocketLike {
  readyState: number; send(d: string): void; close(): void;
  onopen: ((e: unknown) => void) | null; onmessage: ((e: { data: unknown }) => void) | null; onclose: ((e: unknown) => void) | null; onerror: ((e: unknown) => void) | null;
}

export class TwelveDataFeed implements FeedAdapter {
  private tickCbs = new Set<(t: Tick) => void>();
  private statusCbs = new Set<(s: StatusEvent) => void>();
  private subs = new Set<string>();
  private ws: WebSocketLike | null = null;
  private closed = false;
  private attempt = 0;
  private hb: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private lastMsgAt = 0;
  private callTimes: number[] = [];
  private waiters = new Set<ReturnType<typeof setTimeout>>();
  private o: Required<Omit<TDOptions, 'WebSocketImpl' | 'fetchImpl'>> & Pick<TDOptions, 'WebSocketImpl' | 'fetchImpl'>;

  constructor(opts: TDOptions) {
    this.o = {
      wsUrl: 'wss://ws.twelvedata.com/v1/quotes/price', restUrl: 'https://api.twelvedata.com', now: Date.now, random: Math.random,
      creditsPerMin: 8, heartbeatMs: 10_000, silenceMs: 30_000, backoffBaseMs: 1000, backoffMaxMs: 30_000, ...opts,
    };
  }

  connect(): void {
    if (this.closed) return;
    this.emit({ status: this.attempt === 0 ? 'connecting' : 'reconnecting', at: this.o.now(), detail: this.attempt ? `attempt ${this.attempt}` : undefined });
    const WS = this.o.WebSocketImpl ?? (globalThis as unknown as { WebSocket: new (u: string) => WebSocketLike }).WebSocket;
    let ws: WebSocketLike;
    try { ws = new WS(`${this.o.wsUrl}?apikey=${encodeURIComponent(this.o.apiKey)}`); } catch { this.scheduleReconnect('socket construct failed'); return; }
    this.ws = ws; this.lastMsgAt = this.o.now();
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempt = 0; this.lastMsgAt = this.o.now();
      if (this.subs.size) this.sendSub([...this.subs]);
      this.emit({ status: 'live', at: this.o.now() });
      this.hb = setInterval(() => this.beat(ws), this.o.heartbeatMs);
    };
    ws.onmessage = (e) => { if (this.ws === ws) this.onMessage(String(e.data)); };
    ws.onerror = () => { /* close follows; never log the URL (contains the key) */ };
    ws.onclose = () => { if (this.ws === ws) this.dropSocket('closed by server'); };
  }

  private beat(ws: WebSocketLike): void {
    if (this.ws !== ws) return;
    if (this.o.now() - this.lastMsgAt > this.o.silenceMs) { try { ws.close(); } catch { /* ignore */ } this.dropSocket('silent socket'); return; }
    try { ws.send('{"action":"heartbeat"}'); } catch { /* close handler will fire */ }
  }
  private dropSocket(reason: string): void {
    if (this.hb) clearInterval(this.hb); this.hb = null;
    const ws = this.ws; this.ws = null; if (ws) { ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null; try { ws.close(); } catch { /* ignore */ } }
    if (!this.closed) this.scheduleReconnect(reason);
  }
  private scheduleReconnect(reason: string): void {
    if (this.closed || this.retry) return;
    this.attempt++;
    const exp = Math.min(this.o.backoffMaxMs, this.o.backoffBaseMs * 2 ** (this.attempt - 1));
    const delay = Math.round(exp / 2 + (exp / 2) * this.o.random()); // 50-100% of the exponential step
    this.emit({ status: 'reconnecting', at: this.o.now(), detail: `${reason}; retry in ${delay} ms (attempt ${this.attempt})` });
    this.retry = setTimeout(() => { this.retry = null; this.connect(); }, delay);
  }
  private sendSub(symbols: string[]): void {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ action: 'subscribe', params: { symbols: symbols.join(',') } }));
  }
  private onMessage(raw: string): void {
    this.lastMsgAt = this.o.now();
    let m: Record<string, unknown>;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.event === 'price') {
      const price = Number(m.price), ts = Number(m.timestamp);
      this.noteRaw(m, ts);
      this.detectCoarse(String(m.symbol), ts < 1e11 ? ts * 1000 : ts);
      if (!(price > 0) || !Number.isFinite(ts) || typeof m.symbol !== 'string') return;
      const vol = Number(m.volume ?? 0);
      const at = this.o.now(), upstreamMs = ts < 1e11 ? ts * 1000 : ts;
      const t: Tick = { symbol: m.symbol, ts: this.coarse.has(m.symbol) ? at : upstreamMs, price, volume: Number.isFinite(vol) ? vol : 0 };
      for (const cb of this.tickCbs) cb(t);
    } else if (m.event === 'subscribe-status') {
      for (const x of (Array.isArray(m.success) ? m.success : []) as Array<{ symbol?: string }>) if (x?.symbol) { this.accepted.add(x.symbol); this.refused.delete(x.symbol); }
      if (Array.isArray(m.fails) && m.fails.length) {
        const list = m.fails as Array<{ symbol?: string }>, names = list.map((f) => f.symbol).filter(Boolean).join(',');
        for (const f of list) if (f?.symbol) { this.refused.add(f.symbol); this.accepted.delete(f.symbol); }
        this.emit({ status: 'live', at: this.o.now(), detail: `subscribe failed: ${names}` });
      }
    }
  }

  /**
   * Observed on the real feed: the `timestamp` of price events is sometimes quantized to the minute (many ticks, one timestamp,
   * arriving up to 60 s after it). Trusting it would make every repeated price look like a duplicate, freeze "last tick time",
   * and put open/close ordering at the mercy of arrival order. When a symbol shows that pattern we stamp its ticks with the
   * arrival time instead (sticky per symbol), and say so in debug(). Genuine second-resolution feeds never trip this
   * (5 events spanning 4 s+ with a single timestamp, or 20 events spanning 10 s+ with at most 3 distinct timestamps).
   */
  private coarse = new Set<string>(); private seen = new Map<string, Array<{ ts: number; at: number }>>();
  private detectCoarse(symbol: string, tsMs: number): void {
    if (this.coarse.has(symbol)) return;
    const a = this.seen.get(symbol) ?? []; a.push({ ts: tsMs, at: this.o.now() }); if (a.length > 20) a.shift(); this.seen.set(symbol, a);
    const distinct = new Set(a.map((x) => x.ts)).size, span = a[a.length - 1].at - a[0].at;
    if ((a.length >= 5 && distinct === 1 && span >= 4000) || (a.length >= 20 && distinct <= 3 && span >= 10_000)) { this.coarse.add(symbol); this.seen.delete(symbol); }
  }
  /** Which symbols the vendor accepted or refused to stream (plan limits), shown on /healthz so a silent symbol can be explained. */
  private accepted = new Set<string>(); private refused = new Set<string>();
  private rawCount = 0; private rawRecent: Array<{ symbol: string; timestamp: unknown; at: number }> = [];
  private noteRaw(m: Record<string, unknown>, ts: number): void { this.rawCount++; this.rawRecent.push({ symbol: String(m.symbol), timestamp: ts, at: this.o.now() }); if (this.rawRecent.length > 40) this.rawRecent.shift(); }
  /** Market data only, never credentials: lets a deploy be checked from outside (is upstream timestamp resolution 1 s or coarser?). */
  debug(): Record<string, unknown> {
    const by = new Map<string, Array<{ timestamp: unknown; at: number }>>(); for (const r of this.rawRecent) { const a = by.get(r.symbol) ?? []; a.push(r); by.set(r.symbol, a); }
    const per: Record<string, unknown> = {}; for (const [k, a] of by) per[k] = { events: a.length, distinctTimestamps: new Set(a.map((x) => x.timestamp)).size, lastTimestamp: a[a.length - 1].timestamp, lastTimestampLagMs: a[a.length - 1].at - Number(a[a.length - 1].timestamp) * (Number(a[a.length - 1].timestamp) < 1e11 ? 1000 : 1) };
    return { priceEvents: this.rawCount, coarseTimestampSymbols: [...this.coarse], subscribed: [...this.accepted], refusedByVendor: [...this.refused], recent: per };
  }

  subscribe(symbols: string[]): void { const fresh = symbols.filter((s) => !this.subs.has(s)); fresh.forEach((s) => this.subs.add(s)); if (fresh.length) this.sendSub(fresh); }
  unsubscribe(symbols: string[]): void {
    symbols.forEach((s) => this.subs.delete(s));
    if (this.ws && this.ws.readyState === 1 && symbols.length) this.ws.send(JSON.stringify({ action: 'unsubscribe', params: { symbols: symbols.join(',') } }));
  }
  onTick(cb: (t: Tick) => void): () => void { this.tickCbs.add(cb); return () => this.tickCbs.delete(cb); }
  onStatus(cb: (s: StatusEvent) => void): () => void { this.statusCbs.add(cb); return () => this.statusCbs.delete(cb); }
  private emit(s: StatusEvent): void { for (const cb of this.statusCbs) cb(s); }

  /** Sliding-window limiter: at most creditsPerMin REST calls per rolling minute (1 credit per symbol per call). */
  private async slot(): Promise<void> {
    for (;;) {
      if (this.closed) throw new Error('feed closed');
      const now = this.o.now(); this.callTimes = this.callTimes.filter((t) => now - t < 60_000);
      if (this.callTimes.length < this.o.creditsPerMin) { this.callTimes.push(now); return; }
      const wait = 60_000 - (now - this.callTimes[0]) + 5;
      await new Promise<void>((res) => { const h = setTimeout(() => { this.waiters.delete(h); res(); }, wait); this.waiters.add(h); });
    }
  }

  async history(symbol: string, tf: Timeframe, opts: { from?: number; to?: number; limit?: number }): Promise<Bar[]> {
    await this.slot();
    const f = this.o.fetchImpl ?? fetch;
    const q = new URLSearchParams({ symbol, interval: INTERVAL[tf], outputsize: String(Math.min(opts.limit ?? 500, 5000)), timezone: 'UTC', apikey: this.o.apiKey });
    const fmt = (t: number) => new Date(t).toISOString().slice(0, 19).replace('T', ' ');
    if (opts.from !== undefined) q.set('start_date', fmt(opts.from));
    if (opts.to !== undefined) q.set('end_date', fmt(opts.to));
    let res: Response;
    try { res = await f(`${this.o.restUrl}/time_series?${q}`); } catch { throw new Error('twelvedata: network error'); }
    let body: { status?: string; code?: number; message?: string; values?: Array<Record<string, string>> };
    try { body = await res.json(); } catch { throw new Error(`twelvedata: bad response (${res.status})`); }
    if (body.status === 'error' || !Array.isArray(body.values)) throw new Error(`twelvedata: ${body.code ?? res.status} ${String(body.message ?? 'error').replace(this.o.apiKey, '***')}`);
    const bars: Bar[] = [];
    for (const v of body.values) {
      const t = Date.parse(v.datetime.length > 10 ? v.datetime.replace(' ', 'T') + 'Z' : v.datetime + 'T00:00:00Z');
      const [o, h, l, c] = [v.open, v.high, v.low, v.close].map(Number);
      if (![t, o, h, l, c].every(Number.isFinite)) continue;
      bars.push({ t, o, h, l, c, v: Number(v.volume) || 0, first: t, last: t });
    }
    return bars.sort((a, b) => a.t - b.t);
  }

  close(): void {
    this.closed = true;
    if (this.hb) clearInterval(this.hb); this.hb = null;
    if (this.retry) clearTimeout(this.retry); this.retry = null;
    for (const h of this.waiters) clearTimeout(h); this.waiters.clear();
    const ws = this.ws; this.ws = null; if (ws) { ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null; try { ws.close(); } catch { /* ignore */ } }
    this.emit({ status: 'closed', at: this.o.now() });
    this.tickCbs.clear(); this.statusCbs.clear();
  }
}
