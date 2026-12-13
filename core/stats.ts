import type { OhlcSource } from './sources';

export interface RangeStats {
  bars: number; fromT: number; toT: number; open: number; close: number; change: number; changePct: number;
  high: number; low: number; rangePct: number;
  /** Standard deviation of per-bar log returns of closes, in percent. Not annualised. */
  volatilityPct: number;
  trend: 'up' | 'down' | 'flat';
  /** Linear-regression fitted move over the range, in percent of the mean close. */
  fittedChangePct: number;
}

/** Stats over bar indexes [i0, i1] inclusive. Pure, shared by the browser and the agent API. */
export function rangeStats(s: OhlcSource, i0: number, i1: number): RangeStats | null {
  const a = Math.max(0, i0), b = Math.min(s.length - 1, i1);
  if (b < a) return null;
  const n = b - a + 1;
  let high = -Infinity, low = Infinity, sumC = 0;
  for (let i = a; i <= b; i++) { if (s.high(i) > high) high = s.high(i); if (s.low(i) < low) low = s.low(i); sumC += s.close(i); }
  const open = s.open(a), close = s.close(b), mean = sumC / n;
  let vol = 0;
  if (n > 2) {
    let m = 0; const r: number[] = [];
    for (let i = a + 1; i <= b; i++) { const x = Math.log(s.close(i) / s.close(i - 1)); r.push(x); m += x; }
    m /= r.length; let v = 0; for (const x of r) v += (x - m) ** 2;
    vol = Math.sqrt(v / (r.length - 1)) * 100;
  }
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  for (let k = 0; k < n; k++) { const y = s.close(a + k); sx += k; sy += y; sxy += k * y; sxx += k * k; }
  const den = n * sxx - sx * sx, slope = den !== 0 ? (n * sxy - sx * sy) / den : 0;
  const fitted = mean !== 0 ? ((slope * (n - 1)) / mean) * 100 : 0;
  const rangePct = low > 0 ? ((high - low) / low) * 100 : 0;
  const trend = Math.abs(fitted) < Math.max(0.15 * rangePct, 1e-9) ? 'flat' : fitted > 0 ? 'up' : 'down';
  return { bars: n, fromT: s.time(a), toT: s.time(b), open, close, change: close - open, changePct: open !== 0 ? ((close - open) / open) * 100 : 0, high, low, rangePct, volatilityPct: vol, trend, fittedChangePct: fitted };
}
