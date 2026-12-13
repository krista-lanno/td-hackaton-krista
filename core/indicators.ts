/**
 * Indicator math over close prices. Pure, no DOM, no Node APIs. Used only by the agent snapshot (server/snapshot.ts);
 * nothing is drawn on the chart (see DECISIONS #48). Every series has one entry per input close, NaN where there is not enough data yet.
 */

export function ema(c: number[], period: number): number[] {
  const out = new Array<number>(c.length).fill(NaN);
  if (c.length < period) return out;
  let e = 0; for (let i = 0; i < period; i++) e += c[i]; e /= period; out[period - 1] = e;
  const k = 2 / (period + 1);
  for (let i = period; i < c.length; i++) { e = c[i] * k + e * (1 - k); out[i] = e; }
  return out;
}

/** Wilder's RSI. First value at index `period`. */
export function rsi(c: number[], period = 14): number[] {
  const out = new Array<number>(c.length).fill(NaN);
  if (c.length <= period) return out;
  const val = (g: number, l: number) => (l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l));
  let g = 0, l = 0;
  for (let i = 1; i <= period; i++) { const d = c[i] - c[i - 1]; if (d > 0) g += d; else l -= d; }
  g /= period; l /= period; out[period] = val(g, l);
  for (let i = period + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    g = (g * (period - 1) + (d > 0 ? d : 0)) / period; l = (l * (period - 1) + (d < 0 ? -d : 0)) / period;
    out[i] = val(g, l);
  }
  return out;
}

/** MACD line (fast EMA minus slow EMA), its signal line and the histogram. The signal needs `slow + signal - 1` closes. */
export function macd(c: number[], fast = 12, slow = 26, signal = 9): { macd: number[]; signal: number[]; hist: number[] } {
  const f = ema(c, fast), s = ema(c, slow), line = c.map((_, i) => (Number.isNaN(s[i]) ? NaN : f[i] - s[i]));
  const first = slow - 1, sig = new Array<number>(first).fill(NaN).concat(ema(line.slice(first), signal));
  return { macd: line, signal: sig, hist: line.map((m, i) => m - sig[i]) };
}
