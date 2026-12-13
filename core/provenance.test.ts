import { describe, expect, it } from 'vitest';
import { Engine } from './engine';

const M = 60_000, T0 = Date.UTC(2026, 0, 5, 10, 0);
const hist = (i: number, c = 100) => ({ t: T0 + i * M, o: c, h: c + 1, l: c - 1, c, v: 5 });
const tick = (ms: number, price: number) => ({ symbol: 'X', ts: T0 + ms, price, volume: 0 });
const mk = () => new Engine('X', { gapPolicy: { sessions: 'always-open', closureMinMs: 0 }, clock: () => T0 + 10 * M });

describe('per-bar provenance', () => {
  it('REST history bars: source history, no ticks, normal confidence', () => {
    const e = mk(); e.setHistory('1m', [hist(0), hist(1)]);
    expect(e.stores['1m'].provenance(0)).toEqual({ source: 'history', ticks: 0, firstTick: null, lastTick: null, lateTicks: 0, duplicates: 0, patched: false, backfilled: false, confidence: 'normal' });
  });
  it('live bar: source live, tick count, first/last live tick time', () => {
    const e = mk(); e.push(tick(61_000, 10)); e.push(tick(65_000, 11)); e.push(tick(70_000, 9));
    expect(e.stores['1m'].provenance(0)).toMatchObject({ source: 'live', ticks: 3, firstTick: T0 + 61_000, lastTick: T0 + 70_000, lateTicks: 0, patched: false, confidence: 'normal' });
  });
  it('a live tick merged into the forming history bar makes it live, but not patched; first/last are LIVE tick times', () => {
    const e = mk(); e.setHistory('1m', [hist(0), hist(1)]); e.push(tick(M + 30_000, 101));
    expect(e.stores['1m'].provenance(1)).toMatchObject({ source: 'live', ticks: 1, firstTick: T0 + M + 30_000, patched: false, confidence: 'normal' });
  });
  it('a late tick into a closed bar: patched, late count, reduced confidence', () => {
    const e = mk(); e.setHistory('1m', [hist(0), hist(1), hist(2)]); e.push(tick(2 * M + 5_000, 100)); e.push(tick(10_000, 150));
    expect(e.stores['1m'].provenance(0)).toMatchObject({ source: 'live', ticks: 1, lateTicks: 1, patched: true, confidence: 'reduced' });
    expect(e.stores['1m'].provenance(2).patched).toBe(false);
  });
  it('a tick older than the bar\'s latest tick counts as late even inside the same bar', () => {
    const e = mk(); e.push(tick(50_000, 10)); e.push(tick(20_000, 9));
    expect(e.stores['1m'].provenance(0)).toMatchObject({ ticks: 2, lateTicks: 1, confidence: 'reduced' });
  });
  it('exact duplicates are counted on the bar and do not add ticks', () => {
    const e = mk(); e.push(tick(10_000, 10)); e.push(tick(10_000, 10)); e.push(tick(10_000, 10));
    expect(e.stores['1m'].provenance(0)).toMatchObject({ ticks: 1, duplicates: 2 });
  });
  it('backfill: bars it fills in are marked backfill/reduced; one it changes is also patched', () => {
    const e = mk(); e.setHistory('1m', [hist(0), hist(3)]); e.push(tick(3 * M + 1_000, 100)); // bar 3 exists, bars 1-2 are a hole
    e.setHistory('1m', [hist(1, 120), hist(2, 121), { ...hist(0), h: 105 }], true);
    expect(e.stores['1m'].provenance(1)).toMatchObject({ source: 'backfill', backfilled: true, confidence: 'reduced' });
    expect(e.stores['1m'].provenance(0)).toMatchObject({ patched: true, backfilled: true, confidence: 'reduced' });
  });
  it('provenance stays aligned with its bar through inserts and the memory cap', () => {
    const e = new Engine('X', { maxBars: 5, gapPolicy: { sessions: 'always-open', closureMinMs: 0 }, clock: () => T0 });
    for (let i = 0; i < 8; i++) { e.push(tick(i * M + 1000, 10 + i)); e.push(tick(i * M + 1000, 10 + i)); } // each bar: 1 tick + 1 duplicate
    const s = e.stores['1m']; expect(s.length).toBe(5);
    for (let i = 0; i < 5; i++) expect(s.provenance(i)).toMatchObject({ ticks: 1, duplicates: 1, source: 'live' });
  });
});
