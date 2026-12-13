import type { Bar, Gap, UpsertResult } from './types';

/** Typed-column bar store, sorted by t, one bar per bucket. No DOM, no Node APIs. */
export class SeriesStore {
  private cap: number;
  private n = 0;
  private t: Float64Array; private o: Float64Array; private h: Float64Array; private l: Float64Array;
  private c: Float64Array; private v: Float64Array; private first: Float64Array; private last: Float64Array;
  /** Bumped on every mutation so renderers can cheaply detect change. */
  version = 0;
  /** Count of bars dropped from the front by the memory cap. */
  dropped = 0;

  constructor(readonly tfMs: number, readonly maxBars = 20_000, initial = 1024) {
    this.cap = Math.max(16, initial);
    this.t = new Float64Array(this.cap); this.o = new Float64Array(this.cap); this.h = new Float64Array(this.cap);
    this.l = new Float64Array(this.cap); this.c = new Float64Array(this.cap); this.v = new Float64Array(this.cap);
    this.first = new Float64Array(this.cap); this.last = new Float64Array(this.cap);
  }

  get length(): number { return this.n; }
  time(i: number): number { return this.t[i]; }
  open(i: number): number { return this.o[i]; }
  high(i: number): number { return this.h[i]; }
  low(i: number): number { return this.l[i]; }
  close(i: number): number { return this.c[i]; }
  volume(i: number): number { return this.v[i]; }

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
  upsert(b: Bar, addVolume = false): UpsertResult {
    const i = this.lowerBound(b.t);
    if (i < this.n && this.t[i] === b.t) {
      const changed = this.merge(i, b, addVolume);
      if (changed) this.version++;
      return { op: changed ? 'patch' : 'noop', index: i };
    }
    this.ensure(this.n + 1);
    const append = i === this.n;
    if (!append) this.shift(i);
    this.write(i, b);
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
    for (const a of [this.t, this.o, this.h, this.l, this.c, this.v, this.first, this.last]) a.copyWithin(i + 1, i, this.n);
  }

  private dropFront(k: number): void {
    for (const a of [this.t, this.o, this.h, this.l, this.c, this.v, this.first, this.last]) a.copyWithin(0, k, this.n);
    this.n -= k; this.dropped += k;
  }

  private ensure(need: number): void {
    if (need <= this.cap) return;
    let cap = this.cap; while (cap < need) cap *= 2;
    const grow = (a: Float64Array) => { const x = new Float64Array(cap); x.set(a.subarray(0, this.n)); return x; };
    this.t = grow(this.t); this.o = grow(this.o); this.h = grow(this.h); this.l = grow(this.l);
    this.c = grow(this.c); this.v = grow(this.v); this.first = grow(this.first); this.last = grow(this.last);
    this.cap = cap;
  }
}
