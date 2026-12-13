import { formatTime, type TzOffset } from './format';
import type { TimeSource } from './sources';

/**
 * Index-based X axis: bar i has its centre at xOfIndex(i). Closures and holes take no horizontal space.
 * Trade-off: distance on screen is bars, not time; labels and the crosshair carry real time so the chart stays honest,
 * and gaps are drawn as explicit markers (render layer). Time -> x inside a gap is interpolated between neighbours.
 */
export interface TimeScaleParams { plotW: number; barSpacing: number; rightEdge: number }
export interface AxisLabel { index: number; x: number; text: string; major: boolean }

export const xOfIndex = (p: TimeScaleParams, i: number): number => (i + 0.5 - p.rightEdge) * p.barSpacing + p.plotW;
export const indexAtX = (p: TimeScaleParams, x: number): number => (x - p.plotW) / p.barSpacing + p.rightEdge - 0.5;

/** Visible inclusive index range clamped to data, with one bar of overscan. first > last means nothing visible. */
export function visibleRange(p: TimeScaleParams, len: number, out: { first: number; last: number } = { first: 0, last: -1 }) {
  out.first = Math.max(0, Math.floor(indexAtX(p, 0)) - 1);
  out.last = Math.min(len - 1, Math.ceil(indexAtX(p, p.plotW)) + 1);
  return out;
}

/** Time at a (possibly out-of-range, fractional) index; extrapolates by tfMs outside the data. */
export function timeAtIndex(s: TimeSource, i: number): number {
  const n = s.length;
  if (n === 0) return 0;
  if (i < 0) return s.time(0) + i * s.tfMs;
  if (i > n - 1) return s.time(n - 1) + (i - (n - 1)) * s.tfMs;
  const f = Math.floor(i), fr = i - f;
  return fr === 0 || f >= n - 1 ? s.time(f) : s.time(f) + (s.time(f + 1) - s.time(f)) * fr;
}
/** Fractional index of a time (inverse of timeAtIndex). */
export function indexAtTime(s: TimeSource, t: number): number {
  const n = s.length;
  if (n === 0) return 0;
  let lo = 0, hi = n; // first index with time > t
  while (lo < hi) { const m = (lo + hi) >>> 1; if (s.time(m) <= t) lo = m + 1; else hi = m; }
  const j = lo - 1;
  if (j < 0) return (t - s.time(0)) / s.tfMs;
  if (j >= n - 1) return n - 1 + (t - s.time(n - 1)) / s.tfMs;
  return j + (t - s.time(j)) / (s.time(j + 1) - s.time(j));
}

type Step = { ms: number; kind: 'fixed' | 'month' | 'year' };
const MIN = 60_000, H = 3_600_000, D = 86_400_000;
const STEPS: Step[] = [
  ...[1, 2, 5, 10, 15, 30].map((m) => ({ ms: m * MIN, kind: 'fixed' as const })),
  ...[1, 2, 3, 4, 6, 12].map((h) => ({ ms: h * H, kind: 'fixed' as const })),
  { ms: D, kind: 'fixed' }, { ms: 2 * D, kind: 'fixed' }, { ms: 7 * D, kind: 'fixed' },
  { ms: 30 * D, kind: 'month' }, { ms: 365 * D, kind: 'year' },
];

/**
 * Axis labels for the visible range. Labels sit on the first bar that crosses a time boundary, so holes never produce
 * floating labels. Output array is reused by the caller (cache it; recompute only when view or data changed).
 */
export function axisLabels(s: TimeSource, p: TimeScaleParams, tz: TzOffset, minLabelPx: number, out: AxisLabel[]): AxisLabel[] {
  out.length = 0;
  const n = s.length;
  if (n === 0) return out;
  const wantMs = (minLabelPx / p.barSpacing) * s.tfMs;
  const step = STEPS.find((st) => st.ms >= wantMs && st.ms >= s.tfMs) ?? STEPS[STEPS.length - 1];
  const key = (t: number): number => {
    const sh = t + tz(t) * MIN;
    if (step.kind === 'fixed') return Math.floor(sh / step.ms);
    const d = new Date(sh);
    return step.kind === 'month' ? d.getUTCFullYear() * 12 + d.getUTCMonth() : d.getUTCFullYear();
  };
  const dayKey = (t: number) => Math.floor((t + tz(t) * MIN) / D);
  const i0 = Math.max(Math.floor(indexAtX(p, 0)) - 1, -Math.ceil(p.plotW / p.barSpacing));
  const i1 = Math.ceil(indexAtX(p, p.plotW)) + Math.ceil(p.plotW / p.barSpacing);
  let prevT = timeAtIndex(s, i0 - 1), prevKey = key(prevT), lastX = -Infinity;
  for (let i = i0; i <= i1; i++) {
    const t = timeAtIndex(s, i), k = key(t);
    if (k !== prevKey) {
      const x = xOfIndex(p, i);
      if (x >= 0 && x <= p.plotW - minLabelPx * 0.4 && x - lastX >= minLabelPx * 0.9) {
        let text: string, major = false;
        if (step.kind === 'year') { text = formatTime(t, tz, 'yyyy'); major = true; }
        else if (step.kind === 'month') { const yc = new Date(t + tz(t) * MIN).getUTCMonth() === 0; text = formatTime(t, tz, yc ? 'yyyy' : 'MMM'); major = yc; }
        else if (step.ms >= D) { const mc = new Date(t + tz(t) * MIN).getUTCDate() === 1; text = formatTime(t, tz, mc ? 'MMM' : 'd'); major = mc; }
        else if (dayKey(t) !== dayKey(prevT)) { text = formatTime(t, tz, 'MMM d'); major = true; }
        else text = formatTime(t, tz, 'HH:mm');
        out.push({ index: i, x, text, major });
        lastX = x;
      }
      prevKey = k;
    }
    prevT = t;
  }
  return out;
}
