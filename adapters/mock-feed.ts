import type { Bar, Tick, Timeframe } from '../core/types';
import { TF_MS } from '../core/types';
import type { FeedAdapter, StatusEvent } from './feed';

export interface MockSymbol { symbol: string; start: number; vol?: number }
export interface MockOptions { symbols?: MockSymbol[]; tickMs?: number; now?: () => number; seed?: number }

const hash = (n: number, seed: number): number => { let x = (Math.imul(n | 0, 0x45d9f3b) ^ Math.imul(seed | 0, 0x119de1f3)) >>> 0; x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0; x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0; return ((x ^ (x >>> 16)) >>> 0) / 4294967296; };
const smooth = (x: number, seed: number): number => { const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return (hash(i, seed) * (1 - u) + hash(i + 1, seed) * u) * 2 - 1; };
const strHash = (s: string): number => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

export const DEFAULT_MOCK_SYMBOLS: MockSymbol[] = [
  { symbol: 'BTC/USD', start: 91000, vol: 1 }, { symbol: 'EUR/USD', start: 1.0825, vol: 0.12 }, { symbol: 'AAPL', start: 248.5, vol: 0.4 },
];

/**
 * Deterministic, stateless price function: price(sec) is a pure function of the second, so any history window can be
 * regenerated exactly and live ticks agree bit for bit with REST-style history (a reconnect backfill converges).
 */
export class MockFeed implements FeedAdapter {
  private tickCbs = new Set<(t: Tick) => void>();
  private statusCbs = new Set<(s: StatusEvent) => void>();
  private subs = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null; private startTimer: ReturnType<typeof setTimeout> | null = null; private closed = false;
  private last = new Map<string, number>();
  private readonly syms = new Map<string, MockSymbol>();
  private readonly now: () => number;
  private readonly tickMs: number;
  private readonly seed: number;

  constructor(opts: MockOptions = {}) {
    for (const s of opts.symbols ?? DEFAULT_MOCK_SYMBOLS) this.syms.set(s.symbol, s);
    this.now = opts.now ?? Date.now; this.tickMs = opts.tickMs ?? 1000; this.seed = opts.seed ?? 1;
  }
  get symbols(): string[] { return [...this.syms.keys()]; }

  priceAt(symbol: string, sec: number): number {
    const m = this.syms.get(symbol); if (!m) return NaN;
    const s = strHash(symbol) ^ this.seed, vol = m.vol ?? 1;
    const w = 0.02 * smooth(sec / 86_400, s) + 0.008 * smooth(sec / 3_600, s + 1) + 0.002 * smooth(sec / 300, s + 2) + 0.0006 * smooth(sec / 30, s + 3) + 0.00012 * (hash(sec, s + 4) * 2 - 1);
    return +(m.start * Math.exp(w * vol)).toPrecision(8);
  }
  volumeAt(symbol: string, sec: number): number { return 1 + Math.floor(hash(sec, strHash(symbol) ^ 77) * 9); }

  connect(): void {
    this.emitStatus('connecting');
    if (this.closed) return;
    if (this.startTimer) clearTimeout(this.startTimer);
    this.startTimer = setTimeout(() => { this.startTimer = null; if (this.closed) return; this.emitStatus('live'); if (!this.timer) this.timer = setInterval(() => this.pump(), this.tickMs); }, 0);
  }
  subscribe(symbols: string[]): void { const n = this.now(); for (const s of symbols) if (this.syms.has(s)) { this.subs.add(s); this.last.set(s, Math.floor(n / 1000)); } }
  unsubscribe(symbols: string[]): void { for (const s of symbols) { this.subs.delete(s); this.last.delete(s); } }
  onTick(cb: (t: Tick) => void): () => void { this.tickCbs.add(cb); return () => this.tickCbs.delete(cb); }
  onStatus(cb: (s: StatusEvent) => void): () => void { this.statusCbs.add(cb); return () => this.statusCbs.delete(cb); }
  close(): void { this.closed = true; if (this.startTimer) clearTimeout(this.startTimer); this.startTimer = null; if (this.timer) clearInterval(this.timer); this.timer = null; this.emitStatus('closed'); this.tickCbs.clear(); this.statusCbs.clear(); this.subs.clear(); }

  private pump(): void {
    const nowSec = Math.floor(this.now() / 1000);
    for (const sym of this.subs) {
      let from = (this.last.get(sym) ?? nowSec - 1) + 1;
      if (nowSec - from > 5) from = nowSec - 5; // event-loop stall: catch up at most 5 s
      for (let sec = from; sec <= nowSec; sec++) { this.emitTick({ symbol: sym, ts: sec * 1000, price: this.priceAt(sym, sec), volume: this.volumeAt(sym, sec) }); }
      this.last.set(sym, nowSec);
    }
  }

  /** Bars regenerated from the same function the live ticks use. Oldest first, newest bucket may be forming (partial). */
  async history(symbol: string, tf: Timeframe, opts: { from?: number; to?: number; limit?: number }): Promise<Bar[]> {
    if (!this.syms.has(symbol)) return [];
    const ms = TF_MS[tf], nowMs = this.now();
    const to = Math.min(opts.to ?? nowMs, nowMs), limit = Math.min(opts.limit ?? 500, 5000);
    const lastBucket = Math.floor(to / ms) * ms;
    const firstBucket = Math.max(opts.from !== undefined ? Math.floor(opts.from / ms) * ms : -Infinity, lastBucket - (limit - 1) * ms);
    const out: Bar[] = [];
    const stride = Math.max(1, Math.floor(ms / 1000 / 300));
    for (let b = firstBucket; b <= lastBucket; b += ms) {
      const s0 = Math.floor(b / 1000), s1 = Math.min(Math.floor((b + ms) / 1000) - 1, Math.floor(nowMs / 1000));
      if (s1 < s0) continue;
      let o = NaN, c = NaN, h = -Infinity, l = Infinity, v = 0;
      for (let s = s0; s <= s1; s += stride) { const p = this.priceAt(symbol, s); if (Number.isNaN(o)) o = p; c = p; if (p > h) h = p; if (p < l) l = p; v += this.volumeAt(symbol, s) * stride; }
      out.push({ t: b, o, h, l, c, v, first: s0 * 1000, last: s1 * 1000 });
    }
    return out;
  }

  private emitTick(t: Tick): void { for (const cb of this.tickCbs) cb(t); }
  private emitStatus(status: StatusEvent['status'], detail?: string): void { const e = { status, at: this.now(), detail }; for (const cb of this.statusCbs) cb(e); }
}
