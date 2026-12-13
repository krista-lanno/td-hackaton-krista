import type { SeriesStore } from '../core/series';
import type { Timeframe } from '../core/types';
import { rangeStats } from '../core/stats';
import { formatPct, isoTime } from '../core/format';
import { macd, rsi } from '../core/indicators';

/** Candles that make up the price block, the number of candles listed, the closes used for indicators, and how far back events look. */
export const SNAPSHOT_WINDOW = 60, SNAPSHOT_CANDLES = 20, INDICATOR_BARS = 200, EVENT_LOOKBACK = 10, BREAKOUT_BARS = 20, VOLUME_SPIKE = 2;

export interface SnapshotEvent { type: 'macd_cross' | 'rsi_zone' | 'new_high' | 'new_low' | 'volume_spike'; text: string; candlesAgo: number }
export interface Snapshot {
  symbol: string; interval: Timeframe; asOf: string;
  price: { last: number; change: number; changePct: number; windowCandles: number; high: number; low: number };
  /** [time (ISO, bucket start), open, high, low, close, volume], oldest first. The last candle may still be forming. */
  candles: Array<[string, number, number, number, number, number]>;
  indicators: {
    rsi14: { value: number; state: 'overbought' | 'oversold' | 'neutral' } | null;
    macd: { macd: number; signal: number; histogram: number; state: 'bullish' | 'bearish' } | null;
  };
  /** Newest first. candlesAgo 0 is the latest (possibly still forming) candle. */
  events: SnapshotEvent[];
  summary: string;
}

const sig = (x: number, n = 8) => Number(x.toPrecision(n));
const fin = (x: number) => Number.isFinite(x);

/**
 * What the chart shows right now, as plain data, built only from bars we already hold (no LLM, no network).
 * Cheap (about 200 bars) but meant to be called on request, never per tick. Returns null when there are no bars.
 */
export function buildSnapshot(s: SeriesStore, symbol: string, interval: Timeframe, asOf: number): Snapshot | null {
  const len = s.length; if (len === 0) return null;
  const st = rangeStats(s, Math.max(0, len - SNAPSHOT_WINDOW), len - 1)!;
  const a = Math.max(0, len - INDICATOR_BARS), n = len - a;
  const close: number[] = [], high: number[] = [], low: number[] = [], vol: number[] = [];
  for (let i = a; i < len; i++) { close.push(s.close(i)); high.push(s.high(i)); low.push(s.low(i)); vol.push(s.volume(i)); }
  const ago = (i: number) => n - 1 - i, from = Math.max(1, n - EVENT_LOOKBACK);

  const r = rsi(close), m = macd(close), rl = r[n - 1], ml = m.macd[n - 1], sl = m.signal[n - 1], hl = m.hist[n - 1];
  const indicators: Snapshot['indicators'] = {
    rsi14: fin(rl) ? { value: sig(rl, 4), state: rl >= 70 ? 'overbought' : rl <= 30 ? 'oversold' : 'neutral' } : null,
    macd: fin(hl) ? { macd: sig(ml, 4), signal: sig(sl, 4), histogram: sig(hl, 4), state: hl > 0 ? 'bullish' : 'bearish' } : null,
  };

  // Events: the most recent occurrence of each kind inside the lookback window.
  const found = new Map<SnapshotEvent['type'], SnapshotEvent>();
  const note = (type: SnapshotEvent['type'], i: number, text: string) => { found.set(type, { type, text, candlesAgo: ago(i) }); };
  for (let i = from; i < n; i++) {
    const h0 = m.hist[i - 1], h1 = m.hist[i];
    if (fin(h0) && fin(h1)) { if (h0 <= 0 && h1 > 0) note('macd_cross', i, 'MACD crossed above its signal line (bullish)'); else if (h0 >= 0 && h1 < 0) note('macd_cross', i, 'MACD crossed below its signal line (bearish)'); }
    const r0 = r[i - 1], r1 = r[i];
    if (fin(r0) && fin(r1)) {
      if (r0 < 70 && r1 >= 70) note('rsi_zone', i, 'RSI entered overbought (70 or above)'); else if (r0 >= 70 && r1 < 70) note('rsi_zone', i, 'RSI left overbought (fell below 70)');
      else if (r0 > 30 && r1 <= 30) note('rsi_zone', i, 'RSI entered oversold (30 or below)'); else if (r0 <= 30 && r1 > 30) note('rsi_zone', i, 'RSI left oversold (rose above 30)');
    }
    if (i >= BREAKOUT_BARS) {
      let hi = -Infinity, lo = Infinity, v = 0;
      for (let k = i - BREAKOUT_BARS; k < i; k++) { if (high[k] > hi) hi = high[k]; if (low[k] < lo) lo = low[k]; v += vol[k]; }
      if (high[i] > hi) note('new_high', i, `new ${BREAKOUT_BARS}-candle high`); if (low[i] < lo) note('new_low', i, `new ${BREAKOUT_BARS}-candle low`);
      const avg = v / BREAKOUT_BARS; // real Twelve Data symbols have volume 0, so no average means no spike (never divide by 0)
      if (avg > 0 && vol[i] >= VOLUME_SPIKE * avg) note('volume_spike', i, `volume spike, ${sig(vol[i] / avg, 2)}x the ${BREAKOUT_BARS}-candle average`);
    }
  }
  const events = [...found.values()].sort((x, y) => x.candlesAgo - y.candlesAgo);

  const last = s.close(len - 1), top = events[0];
  const parts = [
    `${symbol} ${interval} last ${last}, ${formatPct(st.changePct)} over the last ${st.bars} candles (range ${st.low} to ${st.high})`,
    indicators.rsi14 ? `RSI ${indicators.rsi14.value} is ${indicators.rsi14.state}` : '',
    indicators.macd ? `MACD is ${indicators.macd.state}` : '',
    top ? `${top.text} ${top.candlesAgo === 0 ? 'on the latest candle' : `${top.candlesAgo} candle${top.candlesAgo === 1 ? '' : 's'} ago`}` : `no notable events in the last ${EVENT_LOOKBACK} candles`,
  ].filter(Boolean);

  const candles: Snapshot['candles'] = [];
  for (let i = Math.max(0, len - SNAPSHOT_CANDLES); i < len; i++) candles.push([isoTime(s.time(i)), s.open(i), s.high(i), s.low(i), s.close(i), s.volume(i)]);
  return {
    symbol, interval, asOf: isoTime(asOf),
    price: { last, change: sig(st.change), changePct: sig(st.changePct, 6), windowCandles: st.bars, high: st.high, low: st.low },
    candles, indicators, events, summary: `${parts.join('; ')}.`,
  };
}
