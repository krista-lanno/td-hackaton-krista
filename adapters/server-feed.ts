import type { Bar, Tick, Timeframe } from '../core/types';
import type { FeedAdapter, ResyncCapable, StatusEvent } from './feed';

export interface ServerFeedOptions {
  /** ws(s)://host/ws */ url: string; /** http(s)://host */ httpBase: string;
  WebSocketImpl?: new (url: string) => WsLike; fetchImpl?: typeof fetch; now?: () => number; random?: () => number;
  backoffBaseMs?: number; backoffMaxMs?: number;
}
export interface WsLike { readyState: number; send(d: string): void; close(): void; onopen: ((e: unknown) => void) | null; onmessage: ((e: { data: unknown }) => void) | null; onclose: ((e: unknown) => void) | null; onerror: ((e: unknown) => void) | null }
type Msg = Record<string, unknown> & { type: string };

/** Browser-side adapter for OUR server (never the upstream vendor). Reconnects with backoff + jitter, resubscribes, mirrors upstream feed health. */
export class ServerFeed implements FeedAdapter, ResyncCapable {
  private tickCbs = new Set<(t: Tick) => void>(); private statusCbs = new Set<(s: StatusEvent) => void>();
  private msgCbs = new Set<(m: Msg) => void>(); private resyncCbs = new Set<(tf: Timeframe, from: number) => void>();
  private subs = new Set<string>(); private ws: WsLike | null = null; private closed = false; private attempt = 0;
  private retry: ReturnType<typeof setTimeout> | null = null; private feedOf = new Map<string, string>(); private upstream = new Map<string, string>();
  private lastEmitted = ''; private o: Required<Omit<ServerFeedOptions, 'WebSocketImpl' | 'fetchImpl'>> & Pick<ServerFeedOptions, 'WebSocketImpl' | 'fetchImpl'>;
  constructor(opts: ServerFeedOptions) { this.o = { now: Date.now, random: Math.random, backoffBaseMs: 500, backoffMaxMs: 10_000, ...opts }; }

  connect(): void {
    if (this.closed || this.ws) return;
    this.emit(this.attempt ? 'reconnecting' : 'connecting', this.attempt ? `attempt ${this.attempt}` : undefined);
    const WS = this.o.WebSocketImpl ?? (globalThis as unknown as { WebSocket: new (u: string) => WsLike }).WebSocket;
    let ws: WsLike; try { ws = new WS(this.o.url); } catch { this.scheduleRetry(); return; }
    this.ws = ws;
    ws.onopen = () => { if (this.ws !== ws) return; this.attempt = 0; for (const s of this.subs) this.send({ type: 'sub', symbol: s }); this.refresh(); };
    ws.onmessage = (e) => { if (this.ws === ws) this.handleRaw(String(e.data)); };
    ws.onerror = () => { /* close follows */ };
    ws.onclose = () => { if (this.ws !== ws) return; this.ws = null; if (!this.closed) this.scheduleRetry(); };
  }
  private scheduleRetry(): void {
    if (this.closed || this.retry) return; this.attempt++;
    const exp = Math.min(this.o.backoffMaxMs, this.o.backoffBaseMs * 2 ** (this.attempt - 1)), delay = Math.round(exp / 2 + (exp / 2) * this.o.random());
    this.emit('reconnecting', `retry in ${delay} ms`); this.retry = setTimeout(() => { this.retry = null; this.connect(); }, delay);
  }
  private handleRaw(raw: string): void {
    let m: Msg; try { m = JSON.parse(raw); } catch { return; }
    switch (m.type) {
      case 'tick': { const t: Tick = { symbol: String(m.symbol), ts: Number(m.ts), price: Number(m.price), volume: Number(m.volume) || 0 }; for (const cb of this.tickCbs) cb(t); break; }
      case 'hello': { for (const s of (m.symbols as Array<{ symbol: string; feed: string }>) ?? []) this.feedOf.set(s.symbol, s.feed); for (const s of (m.status as Array<{ feed: string; status: string }>) ?? []) this.upstream.set(s.feed, s.status); this.refresh(); break; }
      case 'status': this.upstream.set(String(m.feed), String(m.status)); this.refresh(); break;
      case 'resync': for (const cb of this.resyncCbs) cb(m.tf as Timeframe, Number(m.from)); break;
    }
    for (const cb of this.msgCbs) cb(m);
  }
  /** Connected to us AND the upstream feeds of the subscribed symbols are healthy. */
  private refresh(): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    const bad = [...this.subs].some((s) => { const st = this.upstream.get(this.feedOf.get(s) ?? ''); return st === 'reconnecting' || st === 'error' || st === 'closed'; });
    this.emit(bad ? 'reconnecting' : 'live', bad ? 'upstream feed reconnecting' : undefined);
  }
  private emit(status: StatusEvent['status'], detail?: string): void { const key = `${status}|${detail ?? ''}`; if (key === this.lastEmitted) return; this.lastEmitted = key; const e = { status, at: this.o.now(), detail }; for (const cb of this.statusCbs) cb(e); }

  send(m: Record<string, unknown>): void { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }
  subscribe(symbols: string[]): void { for (const s of symbols) { this.subs.add(s); this.send({ type: 'sub', symbol: s }); } this.refresh(); }
  unsubscribe(symbols: string[]): void { for (const s of symbols) { this.subs.delete(s); this.send({ type: 'unsub', symbol: s }); } }
  onTick(cb: (t: Tick) => void): () => void { this.tickCbs.add(cb); return () => this.tickCbs.delete(cb); }
  onStatus(cb: (s: StatusEvent) => void): () => void { this.statusCbs.add(cb); return () => this.statusCbs.delete(cb); }
  onMessage(cb: (m: Msg) => void): () => void { this.msgCbs.add(cb); return () => this.msgCbs.delete(cb); }
  onResync(cb: (tf: Timeframe, from: number) => void): () => void { this.resyncCbs.add(cb); return () => this.resyncCbs.delete(cb); }

  async history(symbol: string, tf: Timeframe, opts: { from?: number; to?: number; limit?: number }): Promise<Bar[]> {
    const q = new URLSearchParams({ symbol, tf, limit: String(opts.limit ?? 500) }); if (opts.from !== undefined) q.set('from', String(opts.from)); if (opts.to !== undefined) q.set('to', String(opts.to));
    const res = await (this.o.fetchImpl ?? fetch)(`${this.o.httpBase}/api/history?${q}`);
    const body = await res.json().catch(() => null) as { bars?: number[][]; error?: { message?: string } } | null;
    if (!res.ok || !body?.bars) throw new Error(body?.error?.message ?? `history failed (${res.status})`);
    return body.bars.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v, first: t, last: t }));
  }
  close(): void {
    this.closed = true; if (this.retry) clearTimeout(this.retry); this.retry = null;
    const ws = this.ws; this.ws = null; if (ws) { ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null; try { ws.close(); } catch { /* ignore */ } }
    this.emit('closed'); this.tickCbs.clear(); this.statusCbs.clear(); this.msgCbs.clear(); this.resyncCbs.clear();
  }
}
