import { describe, it, expect, vi, afterEach } from 'vitest';
import { MockFeed } from './mock-feed';
import { FaultInjector } from './fault-injector';
import { Engine } from '../core/engine';
import type { Tick } from '../core/types';

afterEach(() => { vi.useRealTimers(); });
const T = Date.UTC(2026, 0, 5, 12, 0, 0);

describe('MockFeed', () => {
  it('is deterministic and history agrees exactly with live ticks', async () => {
    const f = new MockFeed({ now: () => T + 10 * 60_000 + 30_000 });
    expect(f.priceAt('EUR/USD', 123456)).toBe(f.priceAt('EUR/USD', 123456));
    const eng = new Engine('EUR/USD'); const live: Tick[] = [];
    for (let s = T / 1000; s < T / 1000 + 600; s++) live.push({ symbol: 'EUR/USD', ts: s * 1000, price: f.priceAt('EUR/USD', s), volume: f.volumeAt('EUR/USD', s) });
    live.forEach((t) => eng.push(t));
    const hist = await f.history('EUR/USD', '1m', { from: T, to: T + 599_000, limit: 10 });
    expect(hist).toHaveLength(10);
    for (const h of hist) { const i = eng.stores['1m'].indexOf(h.t); const b = eng.stores['1m'].bar(i); expect([b.o, b.h, b.l, b.c, b.v]).toEqual([h.o, h.h, h.l, h.c, h.v]); }
  });
  it('emits ~1 tick/s per subscribed symbol and cleans up on close', () => {
    vi.useFakeTimers(); let now = T; const f = new MockFeed({ now: () => now }); const got: Tick[] = [];
    f.onTick((t) => got.push(t)); f.connect(); vi.advanceTimersByTime(1); f.subscribe(['BTC/USD', 'AAPL']);
    for (let i = 0; i < 5; i++) { now += 1000; vi.advanceTimersByTime(1000); }
    expect(got.length).toBe(10); f.close(); expect(vi.getTimerCount()).toBe(0);
  });
});

describe('FaultInjector', () => {
  const setup = () => {
    vi.useFakeTimers(); let now = T; const f = new MockFeed({ now: () => now, symbols: [{ symbol: 'AAPL', start: 100 }] });
    const fi = new FaultInjector(f, () => now); const ticks: Tick[] = []; const st: string[] = [];
    fi.onTick((t) => ticks.push(t)); fi.onStatus((s) => st.push(s.status)); fi.connect(); vi.advanceTimersByTime(1); fi.subscribe(['AAPL']);
    const step = (n: number) => { for (let i = 0; i < n; i++) { now += 1000; vi.advanceTimersByTime(1000); } };
    return { fi, ticks, st, step, f };
  };
  it('drop loses ticks and reports reconnecting then live', () => {
    const { fi, ticks, st, step } = setup(); step(3); const before = ticks.length; fi.dropConnection(2500); step(2);
    expect(ticks.length).toBe(before); expect(st).toContain('reconnecting'); step(2); expect(st[st.length - 1]).toBe('live'); expect(ticks.length).toBeGreaterThan(before);
  });
  it('duplicates, out of order, late patch, skip, high volume', () => {
    const { fi, ticks, step } = setup(); step(5); const n = ticks.length; fi.duplicateBurst(3); expect(ticks.length).toBe(n + 3);
    const eng = new Engine('AAPL', { clock: () => 1 }); ticks.forEach((t) => eng.push(t)); expect(eng.integrity.counters.duplicates).toBe(3);
    fi.outOfOrderBurst(3); step(3); const tail = ticks.slice(-3).map((t) => t.ts); expect(tail).toEqual([...tail].sort((a, b) => b - a));
    fi.highVolume(50, 1); step(1); expect(ticks[ticks.length - 1].volume).toBeGreaterThanOrEqual(50);
    const m = ticks.length; fi.skipInterval(2500); step(2); expect(ticks.length).toBe(m);
    fi.close(); expect(vi.getTimerCount()).toBe(0);
  });
});
