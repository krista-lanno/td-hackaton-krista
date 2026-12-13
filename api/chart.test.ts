// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { createChart } from './index';
import type { Bar, Timeframe } from '../core/types';
import type { Theme } from '../render/theme';
import theme from '../demo/theme.json';

const T = (theme as unknown as { themes: { dark: Theme } }).themes.dark;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ctxStub: any = new Proxy({}, { get: (_t, p) => (p === 'measureText' ? (s: string) => ({ width: String(s).length * 6 }) : p === 'canvas' ? {} : () => ctxStub), set: () => true });
const tick = (ts: number, price: number) => ({ symbol: 'X', ts, price });

beforeEach(() => {
  document.body.innerHTML = '<div id="c"></div>';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (HTMLCanvasElement.prototype as any).getContext = () => ctxStub;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});

describe('chart history loading', () => {
  it('loads history for a timeframe even when live ticks already created a forming bar there (regression)', async () => {
    const calls: Timeframe[] = [];
    const loader = async (_s: string, tf: Timeframe): Promise<Bar[]> => { calls.push(tf); const step = tf === '5m' ? 300_000 : 60_000, now = Math.floor(Date.now() / step) * step; return Array.from({ length: 50 }, (_, i) => { const t = now - (50 - i) * step; return { t, o: 100, h: 101, l: 99, c: 100, v: 1, first: t, last: t }; }); };
    const chart = createChart(document.getElementById('c')!, { symbol: 'X', timeframe: '1m', theme: T, loader } as never);
    await Promise.resolve(); await Promise.resolve();
    chart.push(tick(Date.now(), 100)); // aggregates into EVERY timeframe store, so the 5m store is no longer empty
    chart.setTimeframe('5m');
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual(['1m', '5m']);
    expect(chart.getSnapshot().bars).toBeGreaterThanOrEqual(50);
    chart.setTimeframe('1m'); chart.setTimeframe('5m'); await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual(['1m', '5m']); // already loaded: switching back does not refetch
    chart.destroy();
  });
});

describe('state while a timeframe loads (regression: lone candle shown as "ready")', () => {
  const bars = (): Bar[] => { const now = Math.floor(Date.now() / 300_000) * 300_000; return Array.from({ length: 60 }, (_, i) => ({ t: now - (59 - i) * 300_000, o: 1, h: 2, l: 0.5, c: 1.5, v: 1, first: now, last: now })); };
  it('says loading (not ready) until history arrives, even though a live tick already made a forming bar', async () => {
    let release!: (b: Bar[]) => void;
    const loader = (_s: string, tf: Timeframe): Promise<Bar[]> => (tf === '5m' ? new Promise((r) => { release = r; }) : Promise.resolve(bars()));
    const chart = createChart(document.getElementById('c')!, { symbol: 'X', timeframe: '1m', theme: T, loader } as never);
    await new Promise((r) => setTimeout(r, 10));
    chart.push(tick(Date.now(), 100)); chart.setTimeframe('5m');
    expect(chart.getSnapshot().bars).toBe(1);
    expect(chart.getSnapshot().state).toBe('loading');
    release(bars()); await new Promise((r) => setTimeout(r, 10));
    expect(chart.getSnapshot().state).toBe('ready'); expect(chart.getSnapshot().bars).toBeGreaterThan(50);
    chart.destroy();
  });
  it('says error (with retry) when that history fails, instead of showing the lone candle', async () => {
    const loader = (_s: string, tf: Timeframe): Promise<Bar[]> => (tf === '5m' ? Promise.reject(new Error('boom')) : Promise.resolve(bars()));
    const chart = createChart(document.getElementById('c')!, { symbol: 'X', timeframe: '1m', theme: T, loader } as never);
    chart.on('error', () => {}); await new Promise((r) => setTimeout(r, 10));
    chart.push(tick(Date.now(), 100)); chart.setTimeframe('5m'); await new Promise((r) => setTimeout(r, 10));
    expect(chart.getSnapshot().state).toBe('error');
    chart.destroy();
  });
});

describe('reconnect backfill keeps the user zoom (regression)', () => {
  it('setHistory(..., backfill) while following live does not reset bar spacing', async () => {
    const now = Math.floor(Date.now() / 60_000) * 60_000, mk = (n: number): Bar[] => Array.from({ length: n }, (_, i) => ({ t: now - (n - 1 - i) * 60_000, o: 1, h: 2, l: 0.5, c: 1.5, v: 1, first: now, last: now }));
    const chart = createChart(document.getElementById('c')!, { symbol: 'X', timeframe: '1m', theme: T } as never);
    chart.setHistory('1m', mk(100));
    const view = (chart as unknown as { view: { barSpacing: number; followLive: boolean } });
    (chart as unknown as { zoom(f: number, x: number): void }).zoom(3, 300);
    const zoomed = view.view.barSpacing; expect(zoomed).toBeGreaterThan(8);
    chart.setHistory('1m', mk(100).slice(-5), true);
    expect(view.view.barSpacing).toBe(zoomed); expect(view.view.followLive).toBe(true);
    chart.destroy();
  });
});
