import { Chart, type ChartOptions } from './chart';
export { Chart };
export type { ChartOptions, ChartEvents, Snapshot, ViewReport, Perf } from './chart';
export type { Theme } from '../render/theme';
export type { Timeframe, Tick, Bar } from '../core/types';
export type { FeedAdapter } from '../adapters/feed';
export { MockFeed } from '../adapters/mock-feed';
export { FaultInjector } from '../adapters/fault-injector';

/** createChart(container, opts) -> { setHistory, push, setTimeframe, setSymbol, setTheme, resize, getSnapshot, addAnnotation, removeAnnotation, on, off, destroy } */
export function createChart(container: HTMLElement, opts: ChartOptions): Chart { return new Chart(container, opts); }
