import { describe, it, expect } from 'vitest';
import { SeriesStore } from './series';
import { Aggregator } from './aggregator';
import type { Tick } from './types';

const mulberry = (a: number) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const mkTicks = (n: number): Tick[] => { const r = mulberry(7); let p = 100; return Array.from({ length: n }, (_, i) => ({ symbol: 'X', ts: 1_700_000_000_000 + i * 1000 + Math.floor(r() * 10), price: (p += r() - 0.5), volume: 1 + Math.floor(r() * 5) })); };
const snapshot = (s: SeriesStore) => Array.from({ length: s.length }, (_, i) => s.bar(i));
const shuffle = <T,>(a: T[], seed: number) => { const r = mulberry(seed), x = [...a]; for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; } return x; };

describe('aggregator convergence', () => {
  const ticks = mkTicks(600);
  const ref = (() => { const s = new SeriesStore(60_000); const a = new Aggregator(s); ticks.forEach((t) => a.push(t)); return snapshot(s); })();
  it('builds multiple bars', () => expect(ref.length).toBeGreaterThan(5));
  for (const seed of [1, 2, 3, 42]) {
    it(`shuffled order converges (seed ${seed})`, () => {
      const s = new SeriesStore(60_000); const a = new Aggregator(s); shuffle(ticks, seed).forEach((t) => a.push(t));
      expect(snapshot(s)).toEqual(ref);
    });
    it(`shuffled + duplicated converges (seed ${seed})`, () => {
      const s = new SeriesStore(60_000); const a = new Aggregator(s);
      shuffle([...ticks, ...ticks.slice(100, 300)], seed).forEach((t) => a.push(t));
      expect(snapshot(s)).toEqual(ref);
      expect(a.duplicates).toBe(200);
    });
  }
  it('late tick patches the right bar and is flagged late', () => {
    const s = new SeriesStore(60_000); const a = new Aggregator(s);
    const base = 1_700_000_040_000;
    a.push({ symbol: 'X', ts: base + 1000, price: 10 });
    a.push({ symbol: 'X', ts: base + 61_000, price: 11 });
    const r = a.push({ symbol: 'X', ts: base + 2000, price: 12 });
    expect(r.late).toBe(true); expect(r.op).toBe('patch'); expect(r.index).toBe(0);
    expect(s.bar(0).h).toBe(12); expect(s.bar(0).c).toBe(12);
  });
});

describe('SeriesStore', () => {
  it('inserts out of order and keeps sorted, detects gaps', () => {
    const s = new SeriesStore(60_000); const b = (t: number) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 0, first: t, last: t });
    s.upsert(b(180_000)); s.upsert(b(0)); s.upsert(b(60_000)); s.upsert(b(420_000));
    expect(Array.from({ length: s.length }, (_, i) => s.time(i))).toEqual([0, 60_000, 180_000, 420_000]);
    expect(s.gaps()).toEqual([{ fromT: 120_000, toT: 180_000, missingBars: 1 }, { fromT: 240_000, toT: 420_000, missingBars: 3 }]);
  });
  it('memory cap drops oldest', () => {
    const s = new SeriesStore(60_000, 100, 16);
    for (let i = 0; i < 250; i++) s.upsert({ t: i * 60_000, o: i, h: i, l: i, c: i, v: 0, first: 0, last: 0 });
    expect(s.length).toBe(100); expect(s.time(0)).toBe(150 * 60_000); expect(s.dropped).toBe(150);
  });
});
