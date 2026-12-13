import { describe, it, expect } from 'vitest';
import { Engine } from './engine';
import { SeriesStore } from './series';
import { axisLabels, indexAtX, indexAtTime, timeAtIndex, xOfIndex, visibleRange, type AxisLabel } from './time-scale';
import { fitRange, makePriceScale, niceTicks, priceToY, yToPrice } from './price-scale';
import { clampView, initView, jumpToLive, onDataChanged, panPx, resizeView, shiftIndexes, zoomAt } from './view-state';
import { measure } from './measure';
import { rangeStats } from './stats';
import { classifyGap } from './integrity';
import { validateAnnotation } from './annotations';
import { crosshairAt } from './crosshair';
import { UTC, formatDuration } from './format';
import type { Bar, Tick } from './types';

const T0 = Date.UTC(2026, 0, 5, 0, 0, 0); // Monday
const bar = (t: number, c: number, h = c, l = c): Bar => ({ t, o: c, h, l, c, v: 1, first: t, last: t });
const mk = (n: number, tf = 60_000) => { const s = new SeriesStore(tf); for (let i = 0; i < n; i++) s.upsert(bar(T0 + i * tf, 100 + i)); return s; };
const toBars = (s: SeriesStore): Bar[] => Array.from({ length: s.length }, (_, i) => s.bar(i));
const mulberry = (a: number) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

describe('time scale', () => {
  const p = { plotW: 800, barSpacing: 8, rightEdge: 104 };
  it('x/index round trip', () => { for (const i of [0, 10, 99.5]) expect(indexAtX(p, xOfIndex(p, i))).toBeCloseTo(i, 9); });
  it('visible range is clamped to data', () => { const r = visibleRange(p, 100); expect(r.last).toBe(99); expect(r.first).toBeGreaterThanOrEqual(0); });
  it('time/index inverse incl. extrapolation and gaps', () => {
    const s = new SeriesStore(60_000); [0, 1, 2, 10, 11].forEach((k) => s.upsert(bar(T0 + k * 60_000, 1)));
    for (const i of [0, 1.5, 3.25, 4]) expect(indexAtTime(s, timeAtIndex(s, i))).toBeCloseTo(i, 9);
    expect(timeAtIndex(s, 6)).toBe(T0 + 13 * 60_000); expect(timeAtIndex(s, -1)).toBe(T0 - 60_000);
  });
  it('axis labels: ordered, in plot, spaced, no labels over holes', () => {
    const s = mk(500); const out: AxisLabel[] = [];
    axisLabels(s, { plotW: 800, barSpacing: 4, rightEdge: 504 }, UTC, 70, out);
    expect(out.length).toBeGreaterThan(3);
    for (let i = 1; i < out.length; i++) { expect(out[i].x - out[i - 1].x).toBeGreaterThanOrEqual(62); expect(out[i].index).toBeGreaterThan(out[i - 1].index); }
    expect(out.every((l) => l.x >= 0 && l.x <= 800)).toBe(true);
  });
});

describe('price scale', () => {
  it('fits visible highs/lows and round-trips', () => {
    const s = mk(50); const r = { lo: 0, hi: 0 }; expect(fitRange(s, 10, 20, r)).toBe(true); expect(r).toEqual({ lo: 110, hi: 120 });
    const ps = makePriceScale(r.lo, r.hi, 0, 400); expect(ps.lo).toBeLessThan(110); expect(ps.hi).toBeGreaterThan(120);
    expect(yToPrice(ps, priceToY(ps, 115))).toBeCloseTo(115, 9);
    const lg = makePriceScale(10, 1000, 0, 400, { log: true }); expect(lg.log).toBe(true); expect(yToPrice(lg, priceToY(lg, 100))).toBeCloseTo(100, 6);
  });
  it('flat range does not divide by zero', () => { const ps = makePriceScale(5, 5, 0, 100); expect(ps.hi).toBeGreaterThan(ps.lo); expect(Number.isFinite(priceToY(ps, 5))).toBe(true); });
  it('nice ticks are 1-2-5 and inside range', () => {
    const out: number[] = []; const step = niceTicks(101.3, 119.2, 6, false, out);
    expect([1, 2, 5]).toContain(step / 10 ** Math.floor(Math.log10(step))); expect(out.every((v) => v >= 101.3 && v <= 119.2)).toBe(true);
    niceTicks(1, 10000, 8, true, out); expect(out).toContain(10); expect(out).toContain(1000);
  });
});

describe('view state', () => {
  it('follows live on data, stops following after pan, resumes at the edge', () => {
    let v = initView(100); expect(v.followLive).toBe(true);
    v = onDataChanged(v, 101, 800); expect(v.rightEdge).toBe(105);
    v = panPx(v, 80, 101, 800); expect(v.followLive).toBe(false);
    const re = v.rightEdge; v = onDataChanged(v, 102, 800); expect(v.rightEdge).toBe(re);
    v = panPx(v, -10_000, 102, 800); expect(v.followLive).toBe(true);
  });
  it('zoom keeps the bar under the cursor fixed (when not following)', () => {
    let v = clampView({ barSpacing: 8, rightEdge: 60, followLive: false }, 100, 800);
    const before = indexAtX({ plotW: 800, ...v }, 300); v = zoomAt(v, 1.5, 300, 100, 800);
    expect(indexAtX({ plotW: 800, ...v }, 300)).toBeCloseTo(before, 6);
  });
  it('zoom is clamped and resize keeps the right edge anchored', () => {
    let v = initView(100); for (let i = 0; i < 100; i++) v = zoomAt(v, 2, 0, 100, 800); expect(v.barSpacing).toBe(60);
    v = initView(100); const re = v.rightEdge; expect(resizeView(v, 100, 300).rightEdge).toBe(re); expect(jumpToLive(v, 120).rightEdge).toBe(124);
  });
  it('insert before the viewed range shifts the view so the same bars stay on screen', () => {
    const v = clampView({ barSpacing: 8, rightEdge: 60, followLive: false }, 100, 800);
    expect(shiftIndexes(v, 10, 1, 101, 800).rightEdge).toBe(61); expect(shiftIndexes(v, 90, 1, 101, 800).rightEdge).toBe(60);
  });
});

describe('crosshair', () => {
  it('snaps x to the bar and leaves y free', () => {
    const s = mk(100), tp = { plotW: 800, barSpacing: 8, rightEdge: 104 }, ps = makePriceScale(100, 200, 0, 400);
    const c = crosshairAt(xOfIndex(tp, 50) + 2, 123, tp, ps, s); expect(c.index).toBe(50); expect(c.x).toBe(xOfIndex(tp, 50)); expect(c.y).toBe(123);
    expect(crosshairAt(-5, 10, tp, ps, s).active).toBe(false);
  });
});

describe('measure + stats + gaps', () => {
  it('measures pct/delta/bars/high/low/drawdown', () => {
    const s = new SeriesStore(60_000); [100, 110, 90, 95, 120].forEach((c, i) => s.upsert(bar(T0 + i * 60_000, c, c + 1, c - 1)));
    const m = measure(s, 0, 100, 4, 120)!; expect(m.pct).toBeCloseTo(20); expect(m.bars).toBe(4); expect(m.high).toBe(121); expect(m.low).toBe(89);
    expect(m.maxDrawdownPct).toBeCloseTo((20 / 110) * 100, 6); expect(measure(s, 4, 120, 0, 100)!.pct).toBeCloseTo(20);
  });
  it('duration excludes a weekend closure in active time (1h bars)', () => {
    const s = new SeriesStore(3_600_000); const fri = Date.UTC(2026, 0, 9, 21), mon = Date.UTC(2026, 0, 12, 0);
    s.upsert(bar(fri, 1)); s.upsert(bar(fri + 3_600_000, 1)); s.upsert(bar(mon, 1)); s.upsert(bar(mon + 3_600_000, 1));
    const m = measure(s, 0, 1, 3, 1)!; expect(m.closedMs).toBeGreaterThan(40 * 3_600_000); expect(m.activeMs).toBeLessThan(m.elapsedMs); expect(m.missingBars).toBe(0);
    expect(classifyGap({ fromT: fri + 2 * 3_600_000, toT: mon, missingBars: 46 }, 3_600_000, { sessions: 'always-open', closureMinMs: 1 }).kind).toBe('missing');
  });
  it('trend and volatility', () => {
    expect(rangeStats(mk(60), 0, 59)!.trend).toBe('up'); const flat = new SeriesStore(60_000); for (let i = 0; i < 20; i++) flat.upsert(bar(T0 + i * 60_000, 100));
    const f = rangeStats(flat, 0, 19)!; expect(f.volatilityPct).toBe(0); expect(f.trend).toBe('flat'); expect(rangeStats(flat, 5, 2)).toBeNull();
  });
  it('formatDuration', () => { expect(formatDuration(90_000)).toBe('1m 30s'); expect(formatDuration(26 * 3_600_000)).toBe('1d 2h'); });
});

describe('engine', () => {
  const ticks: Tick[] = (() => { const r = mulberry(3); let p = 50; return Array.from({ length: 900 }, (_, i) => ({ symbol: 'X', ts: T0 + i * 1000, price: +(p += r() - 0.5).toFixed(3), volume: 1 })); })();
  const snap = (e: Engine, tf: '1m' | '5m' | '1h') => toBars(e.stores[tf]);
  it('every timeframe converges for shuffled + duplicated input', () => {
    const ref = new Engine('X', { clock: () => 1 }); ticks.forEach((t) => ref.push(t));
    const r = mulberry(9), mix = [...ticks, ...ticks.slice(0, 200)].sort(() => r() - 0.5);
    const e = new Engine('X', { clock: () => 1 }); mix.forEach((t) => e.push(t));
    for (const tf of ['1m', '5m', '1h'] as const) expect(snap(e, tf)).toEqual(snap(ref, tf));
    expect(e.integrity.counters.duplicates).toBe(200); expect(e.integrity.counters.outOfOrder).toBeGreaterThan(0);
  });
  it('timeframe consistency: coarser bars equal the aggregate of finer ones', () => {
    const e = new Engine('X'); ticks.forEach((t) => e.push(t));
    const m = toBars(e.stores['1m']), f = toBars(e.stores['5m']);
    for (const b of f) { const parts = m.filter((x) => x.t >= b.t && x.t < b.t + 300_000); expect(b.h).toBe(Math.max(...parts.map((x) => x.h))); expect(b.l).toBe(Math.min(...parts.map((x) => x.l))); expect(b.o).toBe(parts[0].o); expect(b.c).toBe(parts[parts.length - 1].c); expect(b.v).toBe(parts.reduce((a, x) => a + x.v, 0)); }
  });
  it('late tick patches an old bar and is logged for the flash', () => {
    const e = new Engine('X', { clock: () => 5 }); e.push({ symbol: 'X', ts: T0 + 1000, price: 10, volume: 1 }); e.push({ symbol: 'X', ts: T0 + 130_000, price: 11, volume: 1 });
    const r = e.push({ symbol: 'X', ts: T0 + 2000, price: 12, volume: 1 }); expect(r.outOfOrder).toBe(true);
    expect(e.integrity.counters.patches).toBeGreaterThan(0); expect(e.integrity.recent(0).some((x) => x.type === 'patch' && x.tf === '1m')).toBe(true); expect(e.stores['1m'].high(0)).toBe(12);
  });
  it('history backfill fills a gap and gaps() reports a missing hole when always-open', () => {
    const e = new Engine('X', { gapPolicy: { sessions: 'always-open', closureMinMs: 1 } });
    e.setHistory('1m', [bar(T0, 1), bar(T0 + 60_000, 1), bar(T0 + 300_000, 1)]); expect(e.gaps('1m')[0]).toMatchObject({ missingBars: 3, kind: 'missing' });
    e.setHistory('1m', [bar(T0 + 120_000, 1), bar(T0 + 180_000, 1), bar(T0 + 240_000, 1)], true); expect(e.gaps('1m')).toHaveLength(0); expect(e.integrity.counters.backfills).toBe(1);
  });
  it('reconnect windows open and close', () => {
    const e = new Engine('X'); e.noteStatus({ status: 'reconnecting', at: 10 }); e.noteStatus({ status: 'reconnecting', at: 11 }); e.noteStatus({ status: 'live', at: 20 });
    expect(e.integrity.windows).toEqual([{ start: 10, end: 20, reason: undefined }]); expect(e.integrity.counters.reconnects).toBe(1);
  });
});

describe('annotations', () => {
  it('validates, accepts ISO times, requires agent name', () => {
    const ok = validateAnnotation({ kind: 'line', t1: '2026-01-05T10:00:00Z', p1: 1.1, t2: '2026-01-05T11:00:00Z', p2: 1.2, source: { type: 'agent', name: 'bot' }, label: 'trend' });
    expect(ok.ok && ok.value.source.name).toBe('bot');
    expect(validateAnnotation({ kind: 'zone', t1: 1, p1: 1 }).ok).toBe(false);
    expect(validateAnnotation({ kind: 'note', t1: 1, p1: 1, source: { type: 'agent' } }).ok).toBe(false);
    expect(validateAnnotation({ kind: 'note', t1: 1, p1: 1 }).ok).toBe(true);
  });
});

import { provenanceLine } from './format';
describe('provenanceLine', () => {
  const base = { source: 'live' as const, ticks: 3, firstTick: Date.UTC(2026, 0, 5, 14, 3, 7), lastTick: Date.UTC(2026, 0, 5, 14, 3, 58), lateTicks: 0, duplicates: 0, patched: false, backfilled: false, confidence: 'normal' as const };
  it('describes live, history and reduced-confidence bars in words, not just colour', () => {
    expect(provenanceLine(base, UTC)).toBe('live · 3 ticks 14:03:07-14:03:58');
    expect(provenanceLine({ ...base, source: 'history', ticks: 0, firstTick: null, lastTick: null }, UTC)).toBe('history · REST candle, no live ticks');
    expect(provenanceLine({ ...base, lateTicks: 1, duplicates: 2, patched: true, confidence: 'reduced' }, UTC)).toBe('live · 3 ticks 14:03:07-14:03:58 · 1 late · 2 dup · patched · reduced confidence');
  });
});

describe('reconnect backfill corrects the bar where the outage began (regression)', () => {
  const M = 60_000, T0 = Math.floor(Date.UTC(2026, 0, 5, 10, 0, 0) / M) * M;
  const mk = (now: number) => { const e = new Engine('X', { clock: () => now }); return e; };
  it('a closed bar takes the REST close, high and low even though live ticks already set a later close', () => {
    const e = mk(T0 + 5 * M); e.push({ symbol: 'X', ts: T0 + 20_000, price: 101 }); e.push({ symbol: 'X', ts: T0 + 25_000, price: 101.5 }); // socket drops here
    e.setHistory('1m', [{ t: T0, o: 100, h: 106, l: 99, c: 105, v: 0 }], true);
    const s = e.stores['1m']; expect([s.open(0), s.high(0), s.low(0), s.close(0)]).toEqual([100, 106, 99, 105]);
    expect(s.provenance(0).backfilled).toBe(true); expect(s.provenance(0).confidence).toBe('reduced');
  });
  it('the still-forming bar keeps its newer live close (REST close is partial)', () => {
    const e = mk(T0 + 30_000); e.push({ symbol: 'X', ts: T0 + 20_000, price: 101 });
    e.setHistory('1m', [{ t: T0, o: 100, h: 106, l: 99, c: 105, v: 0 }], true);
    expect(e.stores['1m'].close(0)).toBe(101);
  });
  it('a live tick that arrives after the backfill, from inside that bucket, does not undo the final close', () => {
    const e = mk(T0 + 5 * M); e.setHistory('1m', [{ t: T0, o: 100, h: 106, l: 99, c: 105, v: 0 }], true);
    e.push({ symbol: 'X', ts: T0 + 30_000, price: 103 }); expect(e.stores['1m'].close(0)).toBe(105);
  });
});
