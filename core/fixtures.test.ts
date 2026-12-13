import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { indexAtTime, indexAtX, timeAtIndex, visibleRange, xOfIndex } from './time-scale';
import { fitRange, makePriceScale, niceTicks, priceToY, yToPrice, type PriceScale } from './price-scale';
import { decimalsForStep } from './format';
import { priceScaleFixture, timeScaleFixture, type Case, type Fixture } from './fixtures/build';

/**
 * These tests read ONLY the JSON files, the same way a port (Dart, Swift, Kotlin ...) would: take `in`, call the function, compare with `out`.
 * A second block checks the files are not stale and that a few values match arithmetic done by hand, so the fixtures are not just the code agreeing with itself.
 */
type Any = any; // eslint-disable-line
const load = (name: string): Fixture => JSON.parse(readFileSync(join(__dirname, 'fixtures', `${name}.json`), 'utf8'));
const time = load('time-scale'), price = load('price-scale');
const close = (a: unknown, b: unknown, tol = time.tolerance): void => {
  if (typeof b === 'number' && typeof a === 'number') { if (Number.isNaN(b)) expect(a).toBeNaN(); else expect(Math.abs(a - b) <= tol.abs + tol.rel * Math.abs(b), `${a} vs ${b}`).toBe(true); }
  else if (Array.isArray(b)) { expect(Array.isArray(a) && a.length === b.length, `length ${(a as Any)?.length} vs ${b.length}`).toBe(true); b.forEach((x, i) => close((a as Any)[i], x, tol)); }
  else if (b && typeof b === 'object') { for (const k of Object.keys(b)) close((a as Any)[k], (b as Any)[k], tol); }
  else expect(a).toEqual(b);
};
const series = (times: number[], tfMs: number) => ({ length: times.length, tfMs, time: (i: number) => times[i] });
const ohlc = (bars: Array<[number, number]>) => ({ length: bars.length, tfMs: 60_000, time: (i: number) => i, open: (i: number) => bars[i][0], close: (i: number) => bars[i][1], low: (i: number) => bars[i][0], high: (i: number) => bars[i][1] });
const each = (fx: Fixture, name: string, fn: (c: Case['in']) => unknown) => { const cases = fx.functions[name]; it(`${name}: ${cases.length} cases`, () => { expect(cases.length).toBeGreaterThan(0); for (const c of cases) close(fn(c.in), c.out, fx.tolerance); }); };

describe('time scale fixtures (consumed from JSON)', () => {
  const P = (i: Any) => ({ plotW: i.plotW, barSpacing: i.barSpacing, rightEdge: i.rightEdge });
  each(time, 'xOfIndex', (i: Any) => xOfIndex(P(i), i.index));
  each(time, 'indexAtX', (i: Any) => indexAtX(P(i), i.x));
  each(time, 'visibleRange', (i: Any) => visibleRange(P(i), i.len, { first: 0, last: -1 }));
  each(time, 'timeAtIndex', (i: Any) => timeAtIndex(series(i.times, i.tfMs), i.index));
  each(time, 'indexAtTime', (i: Any) => indexAtTime(series(i.times, i.tfMs), i.t));
});

describe('price scale fixtures (consumed from JSON)', () => {
  each(price, 'fitRange', (i: Any) => { const o = { lo: 0, hi: 0 }; return fitRange(ohlc(i.bars), i.i0, i.i1, o) ? o : null; });
  each(price, 'fitVisible', (i: Any) => { const p = { plotW: i.plotW, barSpacing: i.barSpacing, rightEdge: i.rightEdge }, s = ohlc(i.bars), vr = visibleRange(p, s.length, { first: 0, last: -1 }), o = { lo: 0, hi: 0 }; return { first: vr.first, last: vr.last, fit: fitRange(s, vr.first, vr.last, o) ? o : null }; });
  each(price, 'makePriceScale', (i: Any) => makePriceScale(i.lo, i.hi, i.top, i.height, i.opts));
  each(price, 'priceToY', (i: Any) => priceToY(i.scale as PriceScale, i.price));
  each(price, 'yToPrice', (i: Any) => yToPrice(i.scale as PriceScale, i.y));
  each(price, 'niceTicks', (i: Any) => { const out: number[] = [], step = niceTicks(i.lo, i.hi, i.maxTicks, i.log, out); return { step, ticks: out }; });
  each(price, 'decimalsForStep', (i: Any) => decimalsForStep(typeof i.step === 'string' ? Number(i.step) : i.step));
});

describe('fixtures are honest', () => {
  it('are up to date with the code (run npm run fixtures after changing the core math)', () => {
    expect(JSON.parse(JSON.stringify(timeScaleFixture()))).toEqual(time);
    expect(JSON.parse(JSON.stringify(priceScaleFixture()))).toEqual(price);
  });
  it('match arithmetic done by hand, not only the code', () => {
    // x = (i + 0.5 - rightEdge) * spacing + plotW  ->  (99 + 0.5 - 104) * 8 + 800 = 764
    expect(time.functions.xOfIndex.find((c) => (c.in as Any).plotW === 800 && (c.in as Any).barSpacing === 8 && (c.in as Any).rightEdge === 104 && (c.in as Any).index === 99)!.out).toBe(764);
    // 90000..92000, 6 ticks: raw step 333.3 -> magnitude 100, ratio 3.33 -> step 500
    const t = price.functions.niceTicks.find((c) => (c.in as Any).lo === 90000 && (c.in as Any).hi === 92000 && (c.in as Any).maxTicks === 6)!.out as Any;
    expect(t.step).toBe(500); expect(t.ticks).toEqual([90000, 90500, 91000, 91500, 92000]);
    // 8 percent padding on 90000..92000 adds 160 each side
    const s = price.functions.makePriceScale.find((c) => (c.in as Any).lo === 90000 && (c.in as Any).hi === 92000 && JSON.stringify((c.in as Any).opts) === '{}')!.out as Any;
    expect([s.lo, s.hi]).toEqual([89840, 92160]);
    // label precision: step 0.5 needs 1 decimal, 0.0001 needs 4, a broken step falls back to 2
    const d = (step: number | string) => price.functions.decimalsForStep.find((c) => (c.in as Any).step === step)!.out;
    expect([d(0.5), d(0.0001), d('NaN'), d(0)]).toEqual([1, 4, 2, 2]);
  });
  it('cover the edge cases a port tends to get wrong', () => {
    const f = price.functions; const has = (name: string, pred: (c: Case) => boolean) => expect(f[name].some(pred), name).toBe(true);
    has('fitRange', (c) => c.out === null); has('makePriceScale', (c) => (c.in as Any).lo === (c.in as Any).hi); has('makePriceScale', (c) => (c.in as Any).opts.log === true && (c.in as Any).lo <= 0);
    has('niceTicks', (c) => (c.in as Any).log === true); has('niceTicks', (c) => (c.in as Any).maxTicks === 0); has('niceTicks', (c) => (c.out as Any).ticks.length === 0);
    expect(time.functions.timeAtIndex.some((c) => (c.in as Any).times.length === 0)).toBe(true);
    expect(time.functions.visibleRange.some((c) => (c.out as Any).first > (c.out as Any).last)).toBe(true);
  });
});
