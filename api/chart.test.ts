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
