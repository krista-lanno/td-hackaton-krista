import type { OhlcSource } from './sources';

export interface PriceScale { lo: number; hi: number; top: number; height: number; log: boolean }

/** Min low / max high over [i0, i1]. Returns false if the range is empty. */
export function fitRange(s: OhlcSource, i0: number, i1: number, out: { lo: number; hi: number }): boolean {
  const a = Math.max(0, i0), b = Math.min(s.length - 1, i1);
  if (b < a) return false;
  let lo = Infinity, hi = -Infinity;
  for (let i = a; i <= b; i++) { const l = s.low(i), h = s.high(i); if (l < lo) lo = l; if (h > hi) hi = h; }
  out.lo = lo; out.hi = hi;
  return true;
}

/** Auto-fit scale with padding. Flat ranges get a synthetic span; log falls back to linear for non-positive prices. */
export function makePriceScale(lo: number, hi: number, top: number, height: number, opts: { pad?: number; log?: boolean } = {}): PriceScale {
  const pad = opts.pad ?? 0.08;
  let log = !!opts.log && lo > 0;
  if (!(hi > lo)) { const m = Math.abs(lo) || 1; lo -= m * 0.001; hi += m * 0.001; }
  if (log) { const a = Math.log(lo), b = Math.log(hi), d = (b - a) * pad; lo = Math.exp(a - d); hi = Math.exp(b + d); }
  else { const d = (hi - lo) * pad; lo -= d; hi += d; if (lo <= 0 && !opts.log) { /* keep, linear may cross zero */ } }
  log = log && lo > 0;
  return { lo, hi, top, height, log };
}

export function priceToY(s: PriceScale, p: number): number {
  const f = s.log ? (Math.log(p) - Math.log(s.lo)) / (Math.log(s.hi) - Math.log(s.lo)) : (p - s.lo) / (s.hi - s.lo);
  return s.top + (1 - f) * s.height;
}
export function yToPrice(s: PriceScale, y: number): number {
  const f = 1 - (y - s.top) / s.height;
  return s.log ? Math.exp(Math.log(s.lo) + f * (Math.log(s.hi) - Math.log(s.lo))) : s.lo + f * (s.hi - s.lo);
}

/** 1-2-5 ticks inside [lo, hi]. Returns the step used (for decimals). Log scale uses 1-2-5 per decade. */
export function niceTicks(lo: number, hi: number, maxTicks: number, log: boolean, out: number[]): number {
  out.length = 0;
  if (!(hi > lo) || maxTicks < 1) return 1;
  if (log && lo > 0) {
    const e0 = Math.floor(Math.log10(lo)), e1 = Math.ceil(Math.log10(hi));
    const decades = e1 - e0;
    const mult = decades > maxTicks / 2 ? [1] : decades > maxTicks / 4 ? [1, 5] : [1, 2, 5];
    let minStep = Infinity, prev = NaN;
    for (let e = e0; e <= e1; e++) for (const m of mult) { const v = m * 10 ** e; if (v >= lo && v <= hi) { out.push(v); if (!Number.isNaN(prev)) minStep = Math.min(minStep, v - prev); prev = v; } }
    return Number.isFinite(minStep) ? minStep : 10 ** e0;
  }
  const raw = (hi - lo) / maxTicks, mag = 10 ** Math.floor(Math.log10(raw)), r = raw / mag;
  const step = (r <= 1 ? 1 : r <= 2 ? 2 : r <= 5 ? 5 : 10) * mag;
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.round(v / step) * step);
  return step;
}
