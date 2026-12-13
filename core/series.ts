import { SOURCE_NAMES, SRC_BACKFILL, SRC_HISTORY, SRC_LIVE, type Bar, type Gap, type Provenance, type UpsertResult } from './types';

const F_PATCHED = 1, F_BACKFILLED = 2;
type Col = Float64Array | Uint8Array | Uint16Array | Uint32Array;

/** Typed-column bar store, sorted by t, one bar per bucket. No DOM, no Node APIs. */
export class SeriesStore {
  private cap: number;
  private n = 0;
  private t: Float64Array; private o: Float64Array; private h: Float64Array; private l: Float64Array;
  private c: Float64Array; private v: Float64Array; private first: Float64Array; private last: Float64Array;
  /** Provenance columns (see Provenance). Kept beside the OHLC columns so shifting, growing and the memory cap treat them identically. */
  private src: Uint8Array; private flags: Uint8Array; private ticks: Uint32Array; private lateN: Uint16Array; private dupN: Uint16Array; private liveFirst: Float64Array; private liveLast: Float64Array;
  /** Bumped on every mutation so renderers can cheaply detect change. */
  version = 0;
  /** Count of bars dropped from the front by the memory cap. */
  dropped = 0;

  constructor(readonly tfMs: number, readonly maxBars = 20_000, initial = 1024) {
    this.cap = Math.max(16, initial);
    this.t = new Float64Array(this.cap); this.o = new Float64Array(this.cap); this.h = new Float64Array(this.cap);
    this.l = new Float64Array(this.cap); this.c = new Float64Array(this.cap); this.v = new Float64Array(this.cap);
    this.first = new Float64Array(this.cap); this.last = new Float64Array(this.cap);
    this.src = new Uint8Array(this.cap); this.flags = new Uint8Array(this.cap); this.ticks = new Uint32Array(this.cap); this.lateN = new Uint16Array(this.cap); this.dupN = new Uint16Array(this.cap);
    this.liveFirst = new Float64Array(this.cap); this.liveLast = new Float64Array(this.cap);
  }

  private cols(): Col[] { return [this.t, this.o, this.h, this.l, this.c, this.v, this.first, this.last, this.src, this.flags, this.ticks, this.lateN, this.dupN, this.liveFirst, this.liveLast]; }

  get length(): number { return this.n; }
  time(i: number): number { return this.t[i]; }
  open(i: number): number { return this.o[i]; }
  high(i: number): number { return this.h[i]; }
  low(i: number): number { return this.l[i]; }
  close(i: number): number { return this.c[i]; }
  volume(i: number): number { return this.v[i]; }
  /** Timestamp of the latest LIVE tick merged into bar i (0 if none). */
  provenanceLastTick(i: number): number { return this.liveLast[i]; }

  provenance(i: number): Provenance {
    const live = this.ticks[i] > 0, f = this.flags[i], patched = (f & F_PATCHED) !== 0, backfilled = (f & F_BACKFILLED) !== 0 || this.src[i] === SRC_BACKFILL;
    return { source: SOURCE_NAMES[this.src[i]] ?? 'history', ticks: this.ticks[i], firstTick: live ? this.liveFirst[i] : null, lastTick: live ? this.liveLast[i] : null, lateTicks: this.lateN[i], duplicates: this.dupN[i], patched, backfilled, confidence: patched || backfilled || this.lateN[i] > 0 ? 'reduced' : 'normal' };
  }
  /** Called by the aggregator after a live tick was merged into bar i. */
  noteTick(i: number, ts: number, late: boolean): void { if (i < 0 || i >= this.n) return; if (this.ticks[i] === 0 || ts < this.liveFirst[i]) this.liveFirst[i] = ts; if (ts > this.liveLast[i]) this.liveLast[i] = ts; this.ticks[i]++; if (late && this.lateN[i] < 65535) this.lateN[i]++; }
  noteDuplicate(i: number): void { if (i >= 0 && i < this.n && this.dupN[i] < 65535) { this.dupN[i]++; this.version++; } }

  bar(i: number): Bar {
    return { t: this.t[i], o: this.o[i], h: this.h[i], l: this.l[i], c: this.c[i], v: this.v[i], first: this.first[i], last: this.last[i] };
  }

  /** Index of the first bar with t >= time (n if none). */
  lowerBound(time: number): number {
    let lo = 0, hi = this.n;
    while (lo < hi) { const m = (lo + hi) >>> 1; if (this.t[m] < time) lo = m + 1; else hi = m; }
    return lo;
  }

  /** Last index with t <= time, or -1. */
  indexAtOrBefore(time: number): number { return this.lowerBound(time + 1) - 1; }

  indexOf(time: number): number {
    const i = this.lowerBound(time);
    return i < this.n && this.t[i] === time ? i : -1;
  }

  /**
   * Insert or merge a bar. Merge is commutative: open comes from the earliest `first`,
   * close from the latest `last`, high/low are extrema, volume is max (bar-level merge; see DECISIONS #10).
   */
  upsert(b: Bar, addVolume = false, src: number = SRC_HISTORY): UpsertResult {
    const i = this.lowerBound(b.t);
    if (i < this.n && this.t[i] === b.t) {
      const closed = i < this.n - 1; // a newer bar already exists: this bar had closed
      const changed = this.merge(i, b, addVolume);
      if (changed) {
        this.version++;
        if (closed) this.flags[i] |= F_PATCHED;
        // History merging into a bar that already has live ticks must not relabel it; live and backfill always do.
        if (src !== SRC_HISTORY || this.ticks[i] === 0) this.src[i] = src;
      }
      if (src === SRC_BACKFILL) this.flags[i] |= F_BACKFILLED;
      return { op: changed ? 'patch' : 'noop', index: i };
    }
    this.ensure(this.n + 1);
    const append = i === this.n;
    if (!append) this.shift(i);
    this.write(i, b);
    this.src[i] = src; this.flags[i] = src === SRC_BACKFILL ? F_BACKFILLED : 0; this.ticks[i] = 0; this.lateN[i] = 0; this.dupN[i] = 0; this.liveFirst[i] = 0; this.liveLast[i] = 0;
    this.n++;
    this.version++;
    if (this.n > this.maxBars) { this.dropFront(this.n - this.maxBars); return { op: append ? 'append' : 'insert', index: Math.max(0, i - 1) }; }
    return { op: append ? 'append' : 'insert', index: i };
  }

  /** Gaps between consecutive bars larger than one bucket. Closures and real gaps look the same here; callers classify. */
  gaps(fromIndex = 0, toIndex = this.n): Gap[] {
    const out: Gap[] = [];
    for (let i = Math.max(1, fromIndex + 1); i < Math.min(toIndex, this.n); i++) {
      const d = this.t[i] - this.t[i - 1];
      if (d > this.tfMs) out.push({ fromT: this.t[i - 1] + this.tfMs, toT: this.t[i], missingBars: Math.round(d / this.tfMs) - 1 });
    }
    return out;
  }

  clear(): void { this.n = 0; this.dropped = 0; this.version++; }

  private merge(i: number, b: Bar, addVolume: boolean): boolean {
    let ch = false;
    if (b.first < this.first[i]) { this.o[i] = b.o; this.first[i] = b.first; ch = true; }
    if (b.last > this.last[i]) { this.c[i] = b.c; this.last[i] = b.last; ch = true; }
    else if (b.last === this.last[i] && b.c !== this.c[i]) { this.c[i] = b.c; ch = true; }
    if (b.h > this.h[i]) { this.h[i] = b.h; ch = true; }
    if (b.l < this.l[i]) { this.l[i] = b.l; ch = true; }
    const v = addVolume ? this.v[i] + b.v : Math.max(this.v[i], b.v);
    if (v !== this.v[i]) { this.v[i] = v; ch = true; }
    return ch;
  }

  private write(i: number, b: Bar): void {
    this.t[i] = b.t; this.o[i] = b.o; this.h[i] = b.h; this.l[i] = b.l; this.c[i] = b.c; this.v[i] = b.v;
    this.first[i] = b.first; this.last[i] = b.last;
  }

  private shift(i: number): void {
    for (const a of this.cols()) a.copyWithin(i + 1, i, this.n);
  }

  private dropFront(k: number): void {
    for (const a of this.cols()) a.copyWithin(0, k, this.n);
    this.n -= k; this.dropped += k;
  }

  private ensure(need: number): void {
    if (need <= this.cap) return;
    let cap = this.cap; while (cap < need) cap *= 2;
    const grow = <T extends Col>(a: T): T => { const x = new (a.constructor as new (n: number) => T)(cap); x.set(a.subarray(0, this.n) as never); return x; };
    this.t = grow(this.t); this.o = grow(this.o); this.h = grow(this.h); this.l = grow(this.l);
    this.c = grow(this.c); this.v = grow(this.v); this.first = grow(this.first); this.last = grow(this.last);
    this.src = grow(this.src); this.flags = grow(this.flags); this.ticks = grow(this.ticks); this.lateN = grow(this.lateN); this.dupN = grow(this.dupN); this.liveFirst = grow(this.liveFirst); this.liveLast = grow(this.liveLast);
    this.cap = cap;
  }
}
