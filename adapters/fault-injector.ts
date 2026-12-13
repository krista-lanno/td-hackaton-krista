import type { Bar, Tick, Timeframe } from '../core/types';
import type { FeedAdapter, StatusEvent } from './feed';

export type FaultKind = 'drop' | 'duplicates' | 'outOfOrder' | 'latePatch' | 'skip' | 'burst';

/**
 * Wraps ANY FeedAdapter (mock or real) and injects faults on the delivery side, so the demo can break the feed on demand
 * and the chart must cope exactly as it would with a real upstream problem.
 */
export class FaultInjector implements FeedAdapter {
  private tickCbs = new Set<(t: Tick) => void>();
  private statusCbs = new Set<(s: StatusEvent) => void>();
  private offUp: Array<() => void> = [];
  private recent: Tick[] = [];
  private dropUntil = 0;
  private skipUntil = 0;
  private holdN = 0;
  private held: Tick[] = [];
  private burstUntil = 0;
  private burstMult = 1;
  private rng = 12345;
  private timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly inner: FeedAdapter, private readonly now: () => number = Date.now) {
    this.offUp.push(inner.onTick((t) => this.onUp(t)), inner.onStatus((s) => { if (this.now() >= this.dropUntil) this.emitStatus(s); }));
  }

  /** Disconnect: status goes reconnecting, ticks are lost for `ms`, then live again. Consumer must backfill. */
  dropConnection(ms = 4000): void {
    this.dropUntil = this.now() + ms;
    this.emitStatus({ status: 'reconnecting', at: this.now(), detail: 'injected drop' });
    this.later(() => { this.dropUntil = 0; this.emitStatus({ status: 'live', at: this.now() }); }, ms);
  }
  /** Re-deliver the last n ticks. */
  duplicateBurst(n = 12): void { for (const t of this.recent.slice(-n)) this.deliver({ ...t }); }
  /** Hold the next n ticks, then release them in reverse order. */
  outOfOrderBurst(n = 6): void { this.holdN = n; this.held = []; }
  /** A tick for a bar `barsBack` buckets ago (default 3 minutes) arrives late: patches an old bar. */
  latePatch(symbol: string, price: number, ageMs = 3 * 60_000): void { this.deliver({ symbol, ts: this.now() - ageMs, price, volume: 1 }); }
  /** Silently stop delivering for ms (no status change): leaves a hole and makes the feed go stale. */
  skipInterval(ms = 90_000): void { this.skipUntil = this.now() + ms; }
  /** Message-rate burst: for `seconds`, every real tick is followed by mult-1 extra ticks spread over the next second (50x the normal rate). */
  burst(mult = 50, seconds = 3): void { this.burstMult = mult; this.burstUntil = this.now() + seconds * 1000; }

  private onUp(t: Tick): void {
    const now = this.now();
    if (now < this.dropUntil || now < this.skipUntil) return;
    this.recent.push(t); if (this.recent.length > 200) this.recent.shift();
    if (now < this.burstUntil) {
      let p = t.price;
      for (let k = 1; k < this.burstMult; k++) { this.rng = (Math.imul(this.rng, 1664525) + 1013904223) >>> 0; p = +(p * (1 + ((this.rng / 4294967296) - 0.5) * 0.0004)).toPrecision(8); this.deliver({ symbol: t.symbol, ts: t.ts + Math.floor((k * 1000) / this.burstMult), price: p, volume: 1 }); }
    }
    if (this.holdN > 0) {
      this.held.push(t);
      if (this.held.length >= this.holdN) { const out = this.held.reverse(); this.held = []; this.holdN = 0; for (const x of out) this.deliver(x); }
      return;
    }
    this.deliver(t);
  }
  private deliver(t: Tick): void { for (const cb of this.tickCbs) cb(t); }
  private emitStatus(s: StatusEvent): void { for (const cb of this.statusCbs) cb(s); }
  private later(fn: () => void, ms: number): void { const h = setTimeout(() => { this.timers.delete(h); fn(); }, ms); this.timers.add(h); }

  connect(): void { this.inner.connect(); }
  subscribe(symbols: string[]): void { this.inner.subscribe(symbols); }
  unsubscribe(symbols: string[]): void { this.inner.unsubscribe(symbols); }
  onTick(cb: (t: Tick) => void): () => void { this.tickCbs.add(cb); return () => this.tickCbs.delete(cb); }
  onStatus(cb: (s: StatusEvent) => void): () => void { this.statusCbs.add(cb); return () => this.statusCbs.delete(cb); }
  history(symbol: string, tf: Timeframe, opts: { from?: number; to?: number; limit?: number }): Promise<Bar[]> { return this.inner.history(symbol, tf, opts); }
  close(): void { for (const h of this.timers) clearTimeout(h); this.timers.clear(); for (const o of this.offUp) o(); this.offUp = []; this.tickCbs.clear(); this.statusCbs.clear(); this.inner.close(); }
}
