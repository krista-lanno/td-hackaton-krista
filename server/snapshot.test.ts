import { describe, it, expect } from 'vitest';
import { SeriesStore } from '../core/series';
import { ema, macd, rsi } from '../core/indicators';
import { buildSnapshot } from './snapshot';
import type { Bar } from '../core/types';

const T0 = Date.UTC(2026, 0, 5), TF = 60_000;
const mk = (closes: number[], vol = (i: number) => 10 + (i % 3)) => {
  const s = new SeriesStore(TF);
  closes.forEach((c, i) => { const t = T0 + i * TF, b: Bar = { t, o: c, h: c + 0.5, l: c - 0.5, c, v: vol(i), first: t, last: t }; s.upsert(b); });
  return s;
};
const up = (n: number, start = 100) => Array.from({ length: n }, (_, i) => start + i);
/** Accelerating rise: a straight line has a MACD histogram of about 0, which says nothing about direction. */
const acc = (n: number) => Array.from({ length: n }, (_, i) => 100 + i + (i * i) / 40);

describe('indicators', () => {
  it('RSI is 100 on a pure rise, 0 on a pure fall, NaN before the period', () => {
    expect(rsi(up(30))[29]).toBe(100); expect(rsi(up(30).reverse())[29]).toBe(0);
    expect(Number.isNaN(rsi(up(30))[13])).toBe(true); expect(Number.isNaN(rsi(up(10))[9])).toBe(true);
  });
  it('EMA of a constant is that constant; MACD is positive in an uptrend and needs 34 closes for its signal', () => {
    expect(ema(Array(20).fill(5), 10)[19]).toBeCloseTo(5, 12);
    const m = macd(up(60)); expect(m.hist[59]).not.toBeNaN(); expect(m.macd[59]).toBeGreaterThan(0);
    expect(Number.isNaN(macd(up(33)).hist[32])).toBe(true); expect(Number.isNaN(macd(up(34)).hist[33])).toBe(false);
  });
});

describe('buildSnapshot', () => {
  it('returns null without bars, and no indicators or NaN with few bars', () => {
    expect(buildSnapshot(new SeriesStore(TF), 'X', '1m', T0)).toBeNull();
    const s = buildSnapshot(mk(up(5)), 'X', '1m', T0)!;
    expect(s.indicators).toEqual({ rsi14: null, macd: null }); expect(s.candles).toHaveLength(5); expect(s.summary).toMatch(/^X 1m last 104/); expect(s.summary.endsWith('.')).toBe(true);
  });
  it('shape: last 20 candles, price block, asOf, indicator states', () => {
    const s = buildSnapshot(mk(acc(100)), 'SIM:BTC/USD', '5m', T0)!;
    expect(s).toMatchObject({ symbol: 'SIM:BTC/USD', interval: '5m', asOf: new Date(T0).toISOString() });
    expect(s.candles).toHaveLength(20); expect(s.candles[19]).toEqual([new Date(T0 + 99 * TF).toISOString(), 444.025, 444.525, 443.525, 444.025, expect.any(Number)]);
    expect(s.price).toMatchObject({ last: 444.025, windowCandles: 60, high: 444.525 }); expect(s.price.change).toBeGreaterThan(0);
    expect(s.indicators.rsi14).toEqual({ value: 100, state: 'overbought' }); expect(s.indicators.macd?.state).toBe('bullish');
    expect(JSON.stringify(s)).not.toMatch(/null|NaN|Infinity/);
  });
  it('events: a breakout is a new 20-candle high with candles ago, newest first', () => {
    const closes = [...Array(60).fill(100).map((c, i) => c + (i % 2)), 110, 111];
    const s = buildSnapshot(mk(closes), 'X', '1m', T0)!;
    const hi = s.events.find((e) => e.type === 'new_high');
    expect(hi).toMatchObject({ candlesAgo: 0 }); expect(s.events.some((e) => e.type === 'new_low')).toBe(false);
    expect(s.events.map((e) => e.candlesAgo)).toEqual([...s.events.map((e) => e.candlesAgo)].sort((a, b) => a - b));
    expect(s.summary).toContain('on the latest candle');
  });
  it('events: MACD cross after a turn', () => {
    const closes = [...acc(60), ...Array.from({ length: 6 }, (_, i) => 200 - i * 6)];
    const e = buildSnapshot(mk(closes), 'X', '1m', T0)!.events.find((x) => x.type === 'macd_cross');
    expect(e?.text).toContain('below'); expect(e!.candlesAgo).toBe(5);
  });
  it('volume spike needs a non-zero average: zero volume never produces one (or NaN)', () => {
    const closes = Array(40).fill(100);
    const spike = buildSnapshot(mk(closes, (i) => (i === 39 ? 100 : 10)), 'X', '1m', T0)!;
    expect(spike.events.find((e) => e.type === 'volume_spike')).toMatchObject({ candlesAgo: 0 });
    const none = buildSnapshot(mk(closes, () => 0), 'X', '1m', T0)!; expect(none.events.some((e) => e.type === 'volume_spike')).toBe(false);
    expect(JSON.stringify(none)).not.toMatch(/NaN|Infinity/);
  });
});
