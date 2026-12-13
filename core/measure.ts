import { classifyGap, type GapPolicy, DEFAULT_GAP_POLICY } from './integrity';
import type { OhlcSource } from './sources';
import { formatDuration, formatPct } from './format';

export interface MeasureResult {
  fromT: number; toT: number; fromPrice: number; toPrice: number;
  delta: number; pct: number; bars: number;
  elapsedMs: number; closedMs: number; activeMs: number; missingBars: number;
  high: number; low: number; maxDrawdownPct: number;
  direction: 'up' | 'down' | 'flat'; summary: string;
}

/**
 * Measure between two picked points (bar index + price each). Duration uses real timestamps, so closures are not
 * counted as trading time: activeMs = elapsed minus gaps classified as market closures. Max drawdown is computed on
 * closes (intrabar order of high/low is unknown, so using them would overstate it).
 */
export function measure(s: OhlcSource, ia: number, pa: number, ib: number, pb: number, policy: GapPolicy = DEFAULT_GAP_POLICY): MeasureResult | null {
  if (s.length === 0) return null;
  let i0 = Math.max(0, Math.min(s.length - 1, ia)), i1 = Math.max(0, Math.min(s.length - 1, ib)), p0 = pa, p1 = pb;
  if (i1 < i0) { [i0, i1] = [i1, i0]; [p0, p1] = [p1, p0]; }
  let high = -Infinity, low = Infinity, peak = -Infinity, dd = 0, closedMs = 0, missingBars = 0;
  for (let i = i0; i <= i1; i++) {
    if (s.high(i) > high) high = s.high(i);
    if (s.low(i) < low) low = s.low(i);
    const c = s.close(i);
    if (c > peak) peak = c; else if (peak > 0) dd = Math.max(dd, (peak - c) / peak);
    if (i > i0) {
      const d = s.time(i) - s.time(i - 1);
      if (d > s.tfMs) {
        const g = classifyGap({ fromT: s.time(i - 1) + s.tfMs, toT: s.time(i), missingBars: Math.round(d / s.tfMs) - 1 }, s.tfMs, policy);
        if (g.kind === 'closure') closedMs += d - s.tfMs; else missingBars += g.missingBars;
      }
    }
  }
  const elapsedMs = s.time(i1) - s.time(i0), delta = p1 - p0, pct = p0 !== 0 ? (delta / p0) * 100 : 0;
  const direction = Math.abs(pct) < 0.005 ? 'flat' : delta > 0 ? 'up' : 'down';
  const activeMs = elapsedMs - closedMs;
  const dur = closedMs > 0 ? `${formatDuration(elapsedMs)} (${formatDuration(activeMs)} open)` : formatDuration(elapsedMs);
  return {
    fromT: s.time(i0), toT: s.time(i1), fromPrice: p0, toPrice: p1, delta, pct, bars: i1 - i0,
    elapsedMs, closedMs, activeMs, missingBars, high, low, maxDrawdownPct: dd * 100, direction,
    summary: `${formatPct(pct)} over ${i1 - i0} bars, ${dur}`,
  };
}
