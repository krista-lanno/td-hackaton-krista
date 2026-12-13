/**
 * Golden test vectors for the two pure-math pieces every port needs: the time scale and the price scale.
 * Generated from this TypeScript core (npm run fixtures), consumed by core/fixtures.test.ts and by any other implementation
 * (see PORTING.md). Every case is {in, out}: feed `in` to the named function, expect `out`.
 * Deterministic: a seeded PRNG plus hand-picked edge cases, so regenerating without a code change gives identical bytes.
 */
import { indexAtTime, indexAtX, timeAtIndex, visibleRange, xOfIndex } from '../time-scale';
import { fitRange, makePriceScale, niceTicks, priceToY, yToPrice } from '../price-scale';
import { decimalsForStep } from '../format';

function rng(seed: number): () => number { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const round = (v: number, d: number) => Number(v.toFixed(d));
const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
const series = (times: number[], tfMs: number) => ({ length: times.length, tfMs, time: (i: number) => times[i] });

export const TOLERANCE = { note: 'Compare numbers with |a-b| <= abs + rel*|b|. Linear arithmetic is exact in IEEE doubles, but log/exp/pow/log10 may differ by an ulp between languages.', abs: 1e-9, rel: 1e-12 };
export interface Case { in: Record<string, unknown>; out: unknown }
export interface Fixture { version: 1; description: string; tolerance: typeof TOLERANCE; functions: Record<string, Case[]> }

export function timeScaleFixture(): Fixture {
  const r = rng(12), fn: Record<string, Case[]> = { xOfIndex: [], indexAtX: [], visibleRange: [], timeAtIndex: [], indexAtTime: [] };
  const plotWs = [1, 40, 320, 800, 1243.5, 3000], spacings = [0.02, 0.5, 2.5, 8, 17.3, 60], lens = [0, 1, 2, 50, 1000, 5000];
  for (let k = 0; k < 120; k++) {
    const plotW = pick(r, plotWs), barSpacing = pick(r, spacings), len = pick(r, lens), rightEdge = round((r() * 1.4 - 0.2) * Math.max(len, 1) + r() * 8, 3), p = { plotW, barSpacing, rightEdge };
    const index = round((r() - 0.3) * Math.max(len, 10) * 1.2, 2), x = round((r() * 1.4 - 0.2) * plotW, 2);
    fn.xOfIndex.push({ in: { ...p, index }, out: xOfIndex(p, index) });
    fn.indexAtX.push({ in: { ...p, x }, out: indexAtX(p, x) });
    fn.visibleRange.push({ in: { ...p, len }, out: visibleRange(p, len, { first: 0, last: -1 }) });
  }
  // hand-picked: edges, exact bar centres, round trips
  for (const p of [{ plotW: 800, barSpacing: 8, rightEdge: 104 }, { plotW: 800, barSpacing: 8, rightEdge: 0 }, { plotW: 100, barSpacing: 60, rightEdge: 2.5 }]) for (const index of [-1, 0, 0.5, 99, 100.5]) fn.xOfIndex.push({ in: { ...p, index }, out: xOfIndex(p, index) });
  // series: regular, with holes, one bar, empty
  const T0 = Date.UTC(2026, 0, 5, 10, 0), MIN = 60_000;
  const sets: Array<{ times: number[]; tfMs: number }> = [
    { times: Array.from({ length: 20 }, (_, i) => T0 + i * MIN), tfMs: MIN },
    { times: [0, 1, 2, 3, 7, 8, 9, 20, 21].map((i) => T0 + i * 5 * MIN), tfMs: 5 * MIN },
    { times: [T0], tfMs: MIN }, { times: [], tfMs: MIN },
  ];
  for (const { times, tfMs } of sets) {
    const s = series(times, tfMs), n = times.length;
    for (const index of [-3, -0.5, 0, 0.25, 1, 2.5, n - 1, n - 0.5, n + 2.75, n + 10]) fn.timeAtIndex.push({ in: { times, tfMs, index }, out: timeAtIndex(s, index) });
    const ts = n ? [times[0] - 3 * tfMs, times[0] - 1, times[0], times[0] + tfMs / 2, times[n - 1] - 1, times[n - 1], times[n - 1] + tfMs * 2.5] : [T0];
    for (let i = 0; i + 1 < n; i++) ts.push(times[i], (times[i] + times[i + 1]) / 2, times[i + 1] - 1);
    for (const t of ts) fn.indexAtTime.push({ in: { times, tfMs, t }, out: indexAtTime(s, t) });
  }
  return { version: 1, description: 'Index-based time axis: bar i is centred at x = (i + 0.5 - rightEdge) * barSpacing + plotW. indexAtX is its inverse. visibleRange is the inclusive index range on screen, clamped to [0, len-1] with one bar of overscan; first > last means nothing is visible. timeAtIndex / indexAtTime interpolate across holes and extrapolate by tfMs outside the data (empty series: 0).', tolerance: TOLERANCE, functions: fn };
}

export function priceScaleFixture(): Fixture {
  const r = rng(77), fn: Record<string, Case[]> = { fitRange: [], fitVisible: [], makePriceScale: [], priceToY: [], yToPrice: [], niceTicks: [], decimalsForStep: [] };
  // OHLC fit over an index range (only low and high matter). Out-of-range and empty ranges included.
  for (let k = 0; k < 40; k++) {
    const n = pick(r, [0, 1, 2, 10, 200]), base = pick(r, [0.00012, 1.0734, 91000, 2.5e9]), bars: Array<[number, number]> = [];
    for (let i = 0; i < n; i++) { const c = base * (1 + (r() - 0.5) * 0.04), h = c * (1 + r() * 0.004), l = c * (1 - r() * 0.004); bars.push([Number(l.toPrecision(7)), Number(h.toPrecision(7))]); }
    const i0 = Math.floor(r() * (n + 4)) - 2, i1 = i0 + Math.floor(r() * (n + 2)) - (r() < 0.15 ? 1 : 0), src = { length: n, tfMs: 60_000, time: (i: number) => i, open: (i: number) => bars[i][0], close: (i: number) => bars[i][1], low: (i: number) => bars[i][0], high: (i: number) => bars[i][1] };
    const o = { lo: 0, hi: 0 }, ok = fitRange(src, i0, i1, o);
    fn.fitRange.push({ in: { bars, i0, i1 }, out: ok ? { lo: o.lo, hi: o.hi } : null });
    // the whole chain a chart runs per frame: visible range on screen, then fit that range
    const p = { plotW: pick(r, [320, 800]), barSpacing: pick(r, [2.5, 8, 17.3]), rightEdge: round(r() * n + 4, 2) }, vr = visibleRange(p, n, { first: 0, last: -1 }), o2 = { lo: 0, hi: 0 }, ok2 = fitRange(src, vr.first, vr.last, o2);
    fn.fitVisible.push({ in: { bars, ...p }, out: { first: vr.first, last: vr.last, fit: ok2 ? { lo: o2.lo, hi: o2.hi } : null } });
  }
  const ranges: Array<[number, number]> = [[90000, 92000], [0.99, 1.01], [1.0734, 1.0734], [-5, 5], [0.00001234, 0.00001299], [1e9, 1.002e9], [0, 10], [-100, -50], [5, 5.0000001], [100, 1e6], [0.5, 3e5]];
  const scales: Array<{ lo: number; hi: number; top: number; height: number; opts: { pad?: number; log?: boolean } }> = [];
  for (const [lo, hi] of ranges) for (const opts of [{}, { pad: 0.2 }, { log: true }, { log: true, pad: 0.02 }]) { const top = pick(r, [0, 0, 12]), height = pick(r, [300, 427.5]); scales.push({ lo, hi, top, height, opts }); }
  for (const s of scales) {
    const sc = makePriceScale(s.lo, s.hi, s.top, s.height, s.opts); fn.makePriceScale.push({ in: s, out: sc });
    for (const f of [0, 0.13, 0.5, 0.87, 1, -0.2, 1.1]) {
      const price = sc.log ? Math.exp(Math.log(sc.lo) + f * (Math.log(sc.hi) - Math.log(sc.lo))) : sc.lo + f * (sc.hi - sc.lo), y = priceToY(sc, price);
      fn.priceToY.push({ in: { scale: sc, price }, out: y });
      fn.yToPrice.push({ in: { scale: sc, y: round(sc.top + (1 - f) * sc.height, 3) }, out: yToPrice(sc, round(sc.top + (1 - f) * sc.height, 3)) });
    }
  }
  const tickCases: Array<[number, number, number, boolean]> = [[90000, 92000, 6, false], [0.99, 1.01, 8, false], [-5, 5, 5, false], [0, 1, 1, false], [0.00001234, 0.00001299, 7, false], [1e9, 1.002e9, 6, false], [3, 4, 0, false], [5, 5, 6, false], [100, 1e6, 8, true], [100, 1e6, 3, true], [0.5, 3e5, 10, true], [2, 9, 8, true], [10, 100, 12, true], [-5, 5, 5, true]];
  for (let k = 0; k < 30; k++) { const lo = pick(r, [0.4, 1, 17, 8000, 91234.5]), span = lo * pick(r, [0.001, 0.02, 0.3, 4]); tickCases.push([lo, lo + span, pick(r, [2, 4, 6, 9]), r() < 0.25]); }
  for (const [lo, hi, maxTicks, log] of tickCases) { const out: number[] = [], step = niceTicks(lo, hi, maxTicks, log, out); fn.niceTicks.push({ in: { lo, hi, maxTicks, log }, out: { step, ticks: out } }); }
  for (const step of [1000, 100, 10, 5, 2, 1, 0.5, 0.25, 0.1, 0.05, 0.02, 0.005, 0.0001, 0.00001, 1e-9, 0, -1, Infinity, NaN]) fn.decimalsForStep.push({ in: { step: Number.isFinite(step) ? step : String(step) }, out: decimalsForStep(step) });
  return { version: 1, description: 'Price axis: makePriceScale pads the range (default 8 percent), widens a flat range by 0.1 percent of its magnitude, and falls back to linear when log is requested for a non-positive range. priceToY maps price to a y where top is the high end; yToPrice is the inverse. niceTicks returns 1-2-5 ticks inside [lo, hi] and the step used. decimalsForStep picks the label precision for a tick step (non-finite steps are encoded as the strings "Infinity" and "NaN" in JSON). fitRange is the min low / max high over an inclusive index range, null when empty. fitVisible chains visibleRange and fitRange the way a frame does.', tolerance: TOLERANCE, functions: fn };
}
