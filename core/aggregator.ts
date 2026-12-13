import { SeriesStore } from './series';
import { SRC_LIVE, type Tick, type UpsertResult } from './types';

export interface TickResult extends UpsertResult {
  /** true if the tick was a duplicate and ignored */
  duplicate: boolean;
  /** true if it landed in a bucket older than the newest bar (out-of-order / late patch) */
  late: boolean;
}

export const bucketStart = (ts: number, tfMs: number): number => Math.floor(ts / tfMs) * tfMs;

/** Folds ticks into a SeriesStore by time bucket. Order-independent for distinct ticks; exact duplicates are dropped. */
export class Aggregator {
  private seen = new Set<string>();
  private ring: string[] = [];
  private ringPos = 0;
  duplicates = 0;

  constructor(readonly store: SeriesStore, private dedupeWindow = 4096) {
    this.ring = new Array(dedupeWindow);
  }

  push(tick: Tick): TickResult {
    const key = `${tick.ts}|${tick.price}|${tick.volume ?? 0}`;
    if (this.seen.has(key)) { this.duplicates++; this.store.noteDuplicate(this.store.indexOf(bucketStart(tick.ts, this.store.tfMs))); return { op: 'noop', index: -1, duplicate: true, late: false }; }
    const old = this.ring[this.ringPos];
    if (old !== undefined) this.seen.delete(old);
    this.ring[this.ringPos] = key; this.seen.add(key);
    this.ringPos = (this.ringPos + 1) % this.dedupeWindow;

    const tfMs = this.store.tfMs;
    const t = bucketStart(tick.ts, tfMs);
    const n = this.store.length;
    const ex = this.store.indexOf(t);
    // late = the bucket is older than the newest bar, or the tick is older than the latest tick already merged into its bar
    const late = (n > 0 && t < this.store.time(n - 1)) || (ex >= 0 && this.store.provenance(ex).ticks > 0 && tick.ts < this.store.provenanceLastTick(ex));
    const v = tick.volume ?? 0;
    const r = this.store.upsert({ t, o: tick.price, h: tick.price, l: tick.price, c: tick.price, v, first: tick.ts, last: tick.ts }, true, SRC_LIVE);
    this.store.noteTick(r.index, tick.ts, late);
    return { ...r, duplicate: false, late };
  }
}
