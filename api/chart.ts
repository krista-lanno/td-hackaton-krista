import { Engine } from '../core/engine';
import { AnnotationStore, validateAnnotation, type Annotation, type AnnotationInput } from '../core/annotations';
import { crosshairAt, NO_CROSSHAIR, type Crosshair } from '../core/crosshair';
import { decimalsForStep, formatDuration, formatPrice, UTC, type TzOffset } from '../core/format';
import { gapPolicyFor, staleMsFor, weekendLikely, type GapPolicy } from '../core/integrity';
import { rangeStats } from '../core/stats';
import { measure as measureRange, type MeasureResult } from '../core/measure';
import { fitRange, makePriceScale, niceTicks, yToPrice } from '../core/price-scale';
import { axisLabels, indexAtTime, indexAtX, timeAtIndex, visibleRange, xOfIndex, type AxisLabel, type TimeScaleParams } from '../core/time-scale';
import { TF_MS, TIMEFRAMES, type Bar, type Tick, type Timeframe } from '../core/types';
import { clampView, initView, jumpToLive, onDataChanged, panBars as viewPanBy, panPx, resizeView, retargetView, shiftIndexes, zoomAt, type ViewState } from '../core/view-state';
import { CanvasRenderer } from '../render/canvas/renderer';
import type { FlashMark, GapMark, Layout, MeasureView, OfflineMark, OverlayFrame, StaticFrame } from '../render/frame';
import type { Theme } from '../render/theme';
import { attachInput } from '../input/pointer';
import { Ui, type ViewMessage } from './ui';
import type { FeedAdapter, ResyncCapable, StatusEvent } from '../adapters/feed';

/** Draw counters. `wakeups` counts rAF callbacks, `frames` the ones that actually painted something; the rest of the display's frames never wake the chart at all. */
export interface Perf { wakeups: number; frames: number; staticDraws: number; overlayDraws: number; barsLast: number; barsTotal: number; drawMsTotal: number; drawMsMax: number; drawMsLast: number }
export interface ChartOptions {
  symbol: string; timeframe?: Timeframe; theme: Theme; tzOffset?: TzOffset; feed?: FeedAdapter; /** A policy, or a function of the symbol. Default: gapPolicyFor(symbol) (crypto and SIM never close, others use a weekend/long-hole heuristic). */ gapPolicy?: GapPolicy | ((symbol: string) => GapPolicy);
  /** Milliseconds without a tick before the feed counts as stale. A number, or a function of the symbol. Default: staleMsFor(symbol). */
  staleMs?: number | ((symbol: string) => number); maxBars?: number; log?: boolean;
  /** 'none' captures all touch gestures (default). 'pan-y' lets the page scroll vertically when the chart is embedded in a long page. */
  touchAction?: 'none' | 'pan-y';
  /** true: human annotations are not stored locally, only emitted ('annotate') so a server can echo them back via applyAnnotation(). */
  remoteAnnotations?: boolean;
  /** Called by the chart when it needs bars (initial load, timeframe switch, reconnect backfill). Defaults to feed.history. */
  loader?: (symbol: string, tf: Timeframe, opts: { from?: number; limit?: number }) => Promise<Bar[]>;
  now?: () => number;
}
export interface ViewReport { symbol: string; tf: Timeframe; fromT: number; toT: number; bars: number; crosshair: { t: number; price: number } | null; state: string }
export interface Snapshot {
  symbol: string; timeframe: Timeframe; bars: number; connection: string; state: string;
  viewport: { fromT: number; toT: number; bars: number; followLive: boolean }; crosshair: { time: number; price: number } | null;
  last: Bar | null; range: { open: number; close: number; changePct: number } | null; measure: MeasureResult | null; integrity: Record<string, number>; annotations: Annotation[];
}
export interface ChartEvents {
  view: ViewReport; crosshair: Crosshair; status: { state: string; text: string }; timeframe: Timeframe;
  measure: MeasureResult | null; annotate: AnnotationInput; 'annotation:remove': string; error: Error;
}
type Handler<K extends keyof ChartEvents> = (e: ChartEvents[K]) => void;

const FLASH_MS = 900;
const resolvePolicy = (p: ChartOptions['gapPolicy'], symbol: string): GapPolicy => (typeof p === 'function' ? p(symbol) : p ?? gapPolicyFor(symbol));
const LABEL_PX = 84;

export class Chart {
  readonly engine: Engine;
  private symbol: string; private tf: Timeframe; private theme: Theme;
  private store;
  private view: ViewState = initView(0);
  private layout: Layout = { width: 0, height: 0, plotW: 0, plotH: 0, gutterW: 56, axisH: 26, dpr: 1 };
  private readonly ac = new AbortController();
  private readonly root: HTMLDivElement; private readonly cs: HTMLCanvasElement; private readonly co: HTMLCanvasElement;
  private readonly renderer: CanvasRenderer; private readonly ui: Ui; private readonly ro: ResizeObserver;
  private perf: Perf = { wakeups: 0, frames: 0, staticDraws: 0, overlayDraws: 0, barsLast: 0, barsTotal: 0, drawMsTotal: 0, drawMsMax: 0, drawMsLast: 0 };
  private raf = 0; private dirtyS = true; private dirtyO = true; private resizePending = true; private destroyed = false;
  private timers = new Set<ReturnType<typeof setInterval> | ReturnType<typeof setTimeout>>();
  private listeners = new Map<string, Set<(e: never) => void>>();
  private crosshair: Crosshair = NO_CROSSHAIR; private touchCross = false;
  private meas: MeasureView = { active: false, i0: 0, p0: 0, i1: 0, p1: 0, result: null }; private measDone = false;
  private gutterChars = 6; private focusRing = false;
  private stateMsg: ViewMessage = null; private loading = new Set<string>(); private failed = new Set<string>(); private loaded = new Set<string>();
  private feed?: FeedAdapter; private offFeed: Array<() => void> = []; private feedOwned = false;
  private lastStatus: StatusEvent | null = null; private windowStart = 0; private lastDropped = 0;
  private flashUntil = 0; private integritySeen = -1; private lastViewSent = '';
  private reduced = false; private readonly now: () => number; private readonly tz: TzOffset;
  private remoteAnn: boolean; private readonly localAnn: AnnotationStore; private remoteList: Annotation[] = [];
  // reusable frame buffers (no per-frame allocation)
  private labels: AxisLabel[] = []; private ticks: number[] = []; private gapMarks: GapMark[] = []; private flashes: FlashMark[] = []; private offline: OfflineMark[] = [];
  private vr = { first: 0, last: -1 }; private fit = { lo: 0, hi: 0 };
  private sf!: StaticFrame; private of!: OverlayFrame; private ts: TimeScaleParams = { plotW: 0, barSpacing: 8, rightEdge: 0 };
  private decimals = 2; private psCache = makePriceScale(0, 1, 0, 1);

  constructor(private readonly container: HTMLElement, private readonly opts: ChartOptions) {
    this.symbol = opts.symbol; this.tf = opts.timeframe ?? '1m'; this.theme = opts.theme; this.now = opts.now ?? Date.now; this.tz = opts.tzOffset ?? UTC;
    this.engine = new Engine(this.symbol, { maxBars: opts.maxBars, gapPolicy: resolvePolicy(opts.gapPolicy, this.symbol), clock: this.now });
    this.store = this.engine.stores[this.tf]; this.remoteAnn = !!opts.remoteAnnotations; this.localAnn = this.engine.annotations;
    const sig = this.ac.signal;
    this.reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (typeof matchMedia === 'function') matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', (e) => { this.reduced = e.matches; this.dirtyO = true; this.request(); }, { signal: sig });

    this.root = document.createElement('div');
    Object.assign(this.root.style, { position: 'relative', width: '100%', height: '100%', overflow: 'hidden', userSelect: 'none', webkitUserSelect: 'none', webkitTouchCallout: 'none' } as Partial<CSSStyleDeclaration>);
    this.cs = document.createElement('canvas'); this.co = document.createElement('canvas');
    for (const c of [this.cs, this.co]) Object.assign(c.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', display: 'block' });
    Object.assign(this.co.style, { touchAction: opts.touchAction ?? 'none', outline: 'none', cursor: 'crosshair' });
    this.co.tabIndex = 0; this.co.setAttribute('role', 'application'); this.co.setAttribute('aria-label', `${this.symbol} price chart. Arrow keys pan, plus and minus zoom, End jumps to live, digits 1 to 5 switch timeframe.`);
    const cs = this.cs.getContext('2d'), co = this.co.getContext('2d');
    if (!cs || !co) throw new Error('Canvas 2D is not available');
    this.renderer = new CanvasRenderer(cs, co);
    this.ui = new Ui(() => this.layout.plotW, () => this.jumpLive(), () => this.saveMeasure(), () => this.clearMeasure(), sig);
    this.ui.setTheme(this.theme);
    this.root.append(this.cs, this.co, this.ui.root); container.appendChild(this.root);

    this.sf = { theme: this.theme, layout: this.layout, store: this.store, tz: this.tz, first: 0, last: -1, ts: this.ts, ps: this.psCache, ticks: this.ticks, tickDecimals: 2, labels: this.labels, gaps: this.gapMarks, gapCount: 0, forming: -1, dimmed: false, lastClose: 0, lastUp: true, ready: false, tfMs: this.store.tfMs };
    this.of = { theme: this.theme, layout: this.layout, store: this.store, tz: this.tz, ts: this.ts, ps: this.psCache, decimals: 2, crosshair: this.crosshair, measure: this.meas, flashes: this.flashes, flashCount: 0, offline: this.offline, offlineCount: 0, annotations: [], legend: { index: -1, show: true }, focusRing: false, ready: false };

    attachInput(this.co, {
      hover: (x, y) => this.hover(x, y), leave: () => { if (!this.touchCross) this.setCrosshair(NO_CROSSHAIR); },
      panBy: (dx) => this.pan(dx), zoomBy: (f, x) => this.zoom(f, x), reset: () => this.resetView(),
      measureStart: (x, y) => this.measureStart(x, y), measureMove: (x, y) => this.measureMove(x, y), measureEnd: () => this.measureEnd(),
      longPress: (x, y) => { this.touchCross = true; this.hover(x, y); }, key: (e) => this.onKey(e),
      focusChange: (f, kb) => { this.focusRing = f && kb; this.dirtyO = true; this.request(); },
    }, sig);

    this.ro = new ResizeObserver(() => { this.resizePending = true; this.request(); });
    this.ro.observe(container);
    this.every(1000, () => this.tickClock());
    this.every(250, () => this.reportView());
    this.setStateForData();
    if (opts.feed) this.attachFeed(opts.feed); else if (opts.loader) void this.load(this.tf);
    this.request();
  }

  // ---------- public API ----------
  setHistory(tf: Timeframe, bars: Array<Omit<Bar, 'first' | 'last'> & Partial<Bar>>, isBackfill = false): void {
    if (this.destroyed) return;
    const anchor = tf === this.tf && !this.view.followLive && this.store.length ? timeAtIndex(this.store, indexAtX(this.ts, this.layout.plotW)) : null;
    this.engine.setHistory(tf, bars, isBackfill);
    if (!isBackfill) this.loaded.add(`${this.symbol}|${tf}`);
    if (tf !== this.tf) return;
    const len = this.store.length;
    this.lastDropped = this.store.dropped;
    // A backfill (reconnect) must keep the user's zoom: only a first load resets the view to the default spacing.
    this.view = anchor !== null ? clampView({ ...this.view, rightEdge: indexAtTime(this.store, anchor) + 0.5 }, len, this.layout.plotW) : isBackfill ? onDataChanged(this.view, len, this.layout.plotW) : (this.view.followLive || len === bars.length ? initView(len) : this.view);
    this.loading.delete(`${this.symbol}|${tf}`); this.failed.delete(`${this.symbol}|${tf}`); this.setStateForData(); this.markAll();
  }
  push(tick: Tick): void {
    if (this.destroyed || tick.symbol !== this.symbol) return;
    const res = this.engine.push(tick);
    if (res.duplicate) { this.dirtyO = true; this.request(); return; }
    const r = res.results.find((x) => x.tf === this.tf);
    if (r) {
      const len = this.store.length, dropped = this.store.dropped - this.lastDropped;
      if (dropped > 0) { this.lastDropped = this.store.dropped; this.view = shiftIndexes(this.view, 0, -dropped, len, this.layout.plotW); }
      if (r.op === 'insert') this.view = shiftIndexes(this.view, r.index, 1, len, this.layout.plotW);
      this.view = onDataChanged(this.view, len, this.layout.plotW);
      if (this.stateMsg?.kind === 'empty') this.setStateForData();
    }
    this.markAll();
  }
  setTimeframe(tf: Timeframe): void {
    if (this.destroyed || tf === this.tf || !TIMEFRAMES.includes(tf)) return;
    const prev = this.store, wasLive = this.view.followLive;
    const rightTime = prev.length ? timeAtIndex(prev, indexAtX(this.ts, this.layout.plotW)) : 0;
    this.tf = tf; this.store = this.engine.stores[tf]; this.sf.store = this.of.store = this.store; this.lastDropped = this.store.dropped;
    this.clearMeasure(); this.setCrosshair(NO_CROSSHAIR); this.touchCross = false;
    const len = this.store.length;
    this.view = len === 0 ? initView(0) : wasLive ? initView(len) : retargetView(this.view, indexAtTime(this.store, rightTime), len, this.layout.plotW);
    if (!this.loaded.has(`${this.symbol}|${tf}`)) void this.load(tf); else this.setStateForData();
    this.emit('timeframe', tf); this.markAll();
  }
  setTheme(theme: Theme): void { this.theme = theme; this.sf.theme = this.of.theme = theme; this.ui.setTheme(theme); this.updatePill(); this.markAll(); }
  resize(): void { this.resizePending = true; this.request(); }
  /** Cheap counters for the ?debug panel and benchmarks: how often the loop woke, how often it actually drew, and what a draw cost. */
  getPerf(resetMax = false): Perf { const p = { ...this.perf }; if (resetMax) this.perf.drawMsMax = 0; return p; }
  getSnapshot(): Snapshot {
    const ts = this.ts, vr = visibleRange(ts, this.store.length);
    return {
      symbol: this.symbol, timeframe: this.tf, bars: this.store.length, connection: this.engine.integrity.state(this.now(), this.staleMs()), state: this.stateMsg?.kind ?? 'ready',
      viewport: { fromT: this.store.length ? timeAtIndex(this.store, indexAtX(ts, 0)) : 0, toT: this.store.length ? timeAtIndex(this.store, indexAtX(ts, this.layout.plotW)) : 0, bars: Math.max(0, vr.last - vr.first + 1), followLive: this.view.followLive },
      crosshair: this.crosshair.active ? { time: this.crosshair.time, price: this.crosshair.price } : null,
      last: this.store.length ? { ...this.store.bar(this.store.length - 1) } : null, range: ((r) => (r ? { open: r.open, close: r.close, changePct: r.changePct } : null))(rangeStats(this.store, vr.first, vr.last)), measure: this.meas.result, integrity: { ...this.engine.integrity.counters }, annotations: this.annotationList(),
    };
  }
  addAnnotation(input: unknown): Annotation | null {
    const v = validateAnnotation(input, { type: 'human', name: 'you' }); if (!v.ok) { this.emit('error', new Error(v.error.message)); return null; }
    if (this.remoteAnn) { this.emit('annotate', v.value); return null; }
    const a = this.localAnn.add(v.value); this.emit('annotate', v.value); this.markO(); return a;
  }
  removeAnnotation(id: string): void { if (this.remoteAnn) this.emit('annotation:remove', id); else this.localAnn.remove(id); this.remoteList = this.remoteList.filter((a) => a.id !== id); this.markO(); }
  /** Server-side annotations (agent or echoed human ones). */
  setAnnotations(list: Annotation[]): void { this.remoteList = list.slice(); this.markO(); }
  applyAnnotation(a: Annotation): void { this.remoteList = this.remoteList.filter((x) => x.id !== a.id).concat(a); this.markO(); }
  on<K extends keyof ChartEvents>(evt: K, fn: Handler<K>): void { let s = this.listeners.get(evt); if (!s) this.listeners.set(evt, (s = new Set())); s.add(fn as (e: never) => void); }
  off<K extends keyof ChartEvents>(evt: K, fn: Handler<K>): void { this.listeners.get(evt)?.delete(fn as (e: never) => void); }
  setSymbol(symbol: string): void {
    if (this.destroyed || symbol === this.symbol) return;
    if (this.feed) { this.feed.unsubscribe([this.symbol]); }
    this.symbol = symbol; this.loading.clear(); this.failed.clear(); this.loaded.clear();
    const e = new Engine(symbol, { maxBars: this.opts.maxBars, gapPolicy: resolvePolicy(this.opts.gapPolicy, symbol), clock: this.now });
    (this as { engine: Engine }).engine = e; this.localAnn.clear(); this.remoteList = [];
    this.store = e.stores[this.tf]; this.sf.store = this.of.store = this.store; this.lastDropped = 0; this.view = initView(0); this.gutterChars = 6;
    this.clearMeasure(); this.setCrosshair(NO_CROSSHAIR); this.co.setAttribute('aria-label', `${symbol} price chart. Arrow keys pan, plus and minus zoom, End jumps to live, digits 1 to 5 switch timeframe.`);
    if (this.lastStatus) e.noteStatus(this.lastStatus);
    if (this.feed) this.feed.subscribe([symbol]);
    void this.load(this.tf); this.markAll();
  }
  destroy(): void {
    if (this.destroyed) return; this.destroyed = true;
    this.ac.abort(); if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0;
    for (const t of this.timers) { clearInterval(t as ReturnType<typeof setInterval>); clearTimeout(t as ReturnType<typeof setTimeout>); } this.timers.clear();
    this.ro.disconnect(); for (const o of this.offFeed) o(); this.offFeed = [];
    if (this.feed && this.feedOwned) this.feed.close(); this.feed = undefined;
    this.ui.destroy(); this.root.remove(); this.listeners.clear();
  }

  // ---------- feed wiring ----------
  private attachFeed(feed: FeedAdapter): void {
    this.feed = feed; this.feedOwned = true;
    this.offFeed.push(feed.onTick((t) => this.push(t)), feed.onStatus((s) => this.onFeedStatus(s)));
    const rs = (feed as Partial<ResyncCapable>).onResync; if (rs) this.offFeed.push(rs.call(feed, (tf, from) => void this.backfill(from, tf)));
    feed.connect(); feed.subscribe([this.symbol]); void this.load(this.tf);
  }
  private onFeedStatus(s: StatusEvent): void {
    const prev = this.lastStatus; this.lastStatus = s; this.engine.noteStatus(s);
    if (s.status === 'reconnecting' && (!prev || prev.status !== 'reconnecting')) this.windowStart = s.at;
    if (s.status === 'live' && prev?.status === 'reconnecting' && this.windowStart) { const from = this.windowStart; this.windowStart = 0; void this.backfill(from); }
    this.updatePill(); this.markAll();
  }
  private loadBars(tf: Timeframe, o: { from?: number; limit?: number }): Promise<Bar[]> {
    if (this.opts.loader) return this.opts.loader(this.symbol, tf, o);
    if (this.feed) return this.feed.history(this.symbol, tf, o);
    return Promise.resolve([]);
  }
  private async load(tf: Timeframe): Promise<void> {
    if (!this.feed && !this.opts.loader) { this.setStateForData(); return; }
    const key = `${this.symbol}|${tf}`; if (this.loading.has(key)) return;
    this.loading.add(key); this.failed.delete(key); this.setStateForData();
    const sym = this.symbol;
    try { const bars = await this.loadBars(tf, { limit: 1000 }); if (this.destroyed || sym !== this.symbol) return; this.loading.delete(key); this.setHistory(tf, bars); }
    catch (e) { if (this.destroyed || sym !== this.symbol) return; this.loading.delete(key); this.failed.add(key); this.setStateForData(); this.emit('error', e as Error); }
  }
  /** After a reconnect: re-fetch the lost window for every timeframe that already holds data. */
  private async backfill(from: number, only?: Timeframe): Promise<void> {
    const sym = this.symbol;
    for (const tf of only ? [only] : TIMEFRAMES) {
      if (this.engine.stores[tf].length === 0) continue;
      try { const bars = await this.loadBars(tf, { from: from - 2 * TF_MS[tf], limit: 1000 }); if (this.destroyed || sym !== this.symbol) return; this.setHistory(tf, bars, true); } catch (e) { if (!this.destroyed) this.emit('error', e as Error); }
    }
  }

  // ---------- input ----------
  private plotPoint(x: number, y: number): { x: number; y: number } | null { return x >= 0 && x <= this.layout.plotW && y >= 0 && y <= this.layout.plotH ? { x, y } : null; }
  private hover(x: number, y: number): void {
    if (this.meas.active && !this.measDone) return;
    const p = this.plotPoint(x, y); if (!p) { if (!this.touchCross) this.setCrosshair(NO_CROSSHAIR); return; }
    this.setCrosshair(crosshairAt(x, y, this.ts, this.psCache, this.store));
  }
  private setCrosshair(c: Crosshair): void { this.crosshair = c; this.of.crosshair = c; this.of.legend.index = c.active ? c.index : this.store.length - 1; this.dirtyO = true; this.emit('crosshair', c); this.request(); }
  private pan(dx: number): void { this.view = panPx(this.view, dx, this.store.length, this.layout.plotW); this.markAll(); }
  private zoom(f: number, x: number): void { this.view = zoomAt(this.view, f, x, this.store.length, this.layout.plotW); this.markAll(); }
  private resetView(): void { this.view = initView(this.store.length); this.clearMeasure(); this.markAll(); }
  private jumpLive(): void { this.view = jumpToLive(this.view, this.store.length); this.markAll(); }
  private pick(x: number, y: number): { i: number; p: number } { const i = Math.max(0, Math.min(this.store.length - 1, Math.round(indexAtX(this.ts, x)))); return { i, p: yToPrice(this.psCache, y) }; }
  private measureStart(x: number, y: number): void {
    if (!this.store.length) return; const a = this.pick(x, y);
    this.meas = { active: true, i0: a.i, p0: a.p, i1: a.i, p1: a.p, result: null }; this.of.measure = this.meas; this.measDone = false; this.ui.showMeasureBar(false); this.markO();
  }
  private measureMove(x: number, y: number): void {
    if (!this.meas.active || this.measDone) return; const b = this.pick(x, y); this.meas.i1 = b.i; this.meas.p1 = b.p;
    this.meas.result = measureRange(this.store, this.meas.i0, this.meas.p0, this.meas.i1, this.meas.p1, this.engine.gapPolicy);
    this.setCrosshair(crosshairAt(x, y, this.ts, this.psCache, this.store)); this.emit('measure', this.meas.result); this.markO();
  }
  private measureEnd(): void { if (!this.meas.active) return; if (!this.meas.result || this.meas.result.bars === 0) { this.clearMeasure(); return; } this.measDone = true; this.ui.showMeasureBar(true); this.markO(); }
  private clearMeasure(): void { this.meas = { active: false, i0: 0, p0: 0, i1: 0, p1: 0, result: null }; this.of.measure = this.meas; this.measDone = false; this.ui.showMeasureBar(false); this.emit('measure', null); this.markO(); }
  private saveMeasure(): void {
    const r = this.meas.result; if (!r) return;
    const s = this.store, ia = Math.min(this.meas.i0, this.meas.i1), ib = Math.max(this.meas.i0, this.meas.i1), up = this.meas.i0 <= this.meas.i1;
    this.addAnnotation({ kind: 'measure', t1: s.time(ia), p1: up ? this.meas.p0 : this.meas.p1, t2: s.time(ib), p2: up ? this.meas.p1 : this.meas.p0, label: r.summary, meta: { change_pct: +r.pct.toFixed(4), delta: +r.delta.toFixed(8), bars: r.bars, duration_ms: r.elapsedMs, missing_bars: r.missingBars, high: r.high, low: r.low, max_drawdown_pct: +r.maxDrawdownPct.toFixed(4), direction: r.direction } });
    this.clearMeasure();
  }
  private onKey(e: KeyboardEvent): boolean {
    const len = this.store.length, w = this.layout.plotW;
    switch (e.key) {
      case 'ArrowLeft': this.view = viewPanBy(this.view, e.shiftKey ? -30 : -5, len, w); break;
      case 'ArrowRight': this.view = viewPanBy(this.view, e.shiftKey ? 30 : 5, len, w); break;
      case '+': case '=': case 'ArrowUp': this.view = zoomAt(this.view, 1.25, w, len, w); break;
      case '-': case '_': case 'ArrowDown': this.view = zoomAt(this.view, 0.8, w, len, w); break;
      case 'End': this.jumpLive(); return true;
      case '0': case 'Home': this.resetView(); return true;
      case 'Escape': this.clearMeasure(); this.touchCross = false; this.setCrosshair(NO_CROSSHAIR); return true;
      case 'Enter': if (this.measDone) { this.saveMeasure(); return true; } return false;
      case 'Delete': case 'Backspace': { const mine = this.annotationList().filter((a) => a.source.type === 'human').pop(); if (mine) this.removeAnnotation(mine.id); return true; }
      default: { const n = Number(e.key); if (Number.isInteger(n) && n >= 1 && n <= TIMEFRAMES.length && !e.ctrlKey && !e.metaKey) { this.setTimeframe(TIMEFRAMES[n - 1]); return true; } return false; }
    }
    this.markAll(); return true;
  }

  // ---------- state, scheduling ----------
  private annotationList(): Annotation[] { return this.remoteAnn ? this.remoteList : this.localAnn.list().concat(this.remoteList); }
  private setStateForData(): void {
    const key = `${this.symbol}|${this.tf}`;
    // A timeframe whose history has not arrived yet is not "ready" just because live ticks already made one forming bar in it: that showed a lone candle.
    const pending = !this.loaded.has(key);
    if (this.store.length > 0 && !(pending && (this.loading.has(key) || this.failed.has(key)))) this.stateMsg = null;
    else if (this.failed.has(key)) this.stateMsg = { kind: 'error', text: `Couldn't load ${this.symbol} ${this.tf} history.`, retry: () => void this.load(this.tf) };
    else if (this.loading.has(key)) this.stateMsg = { kind: 'loading', text: `Loading ${this.symbol} ${this.tf}...` };
    else this.stateMsg = { kind: 'empty', text: 'No data yet. Waiting for the first ticks.' };
    this.ui.setMessage(this.stateMsg);
  }
  private staleMs(): number { const o = this.opts.staleMs; return typeof o === 'function' ? o(this.symbol) : o ?? staleMsFor(this.symbol); }
  private conn() { return this.engine.integrity.state(this.now(), this.staleMs(), this.engine.gapPolicy.sessions); }
  private updatePill(): void {
    const st = this.conn(), last = this.engine.integrity.lastTickAt, age = last === null ? null : (this.now() - last) / 1000;
    const ageTxt = age === null ? '' : age < 90 ? `${age.toFixed(age < 10 ? 1 : 0)}s` : formatDuration(age * 1000);
    const lastBar = this.store.length ? formatDuration(Math.max(0, this.now() - this.store.time(this.store.length - 1))) : '', closed = this.engine.gapPolicy.sessions === 'heuristic' && weekendLikely(this.now());
    const quiet = `${closed ? 'Market likely closed' : 'Quiet'} · ${age === null ? (lastBar ? `last bar ${lastBar} ago` : 'no ticks yet') : `last tick ${ageTxt} ago`}`;
    const text = st === 'quiet' ? quiet : st === 'live' ? `Live · ${ageTxt}` : st === 'stale' && age === null ? 'Stale · no ticks received' : st === 'stale' ? `Stale · last tick ${ageTxt} ago` : st === 'reconnecting' ? 'Reconnecting…' : st === 'connecting' ? 'Connecting…' : st === 'error' ? 'Feed error' : 'Closed';
    this.ui.setPill(st, text, this.reduced); this.updateChip(); this.ui.layout(this.layout.plotW); this.emit('status', { state: st, text });
  }
  private chipKey = '';
  private updateChip(): void {
    const ig = this.engine.integrity, c = ig.counters, len = this.store.length, key = `${ig.version}|${this.store.version}|${this.tf}`;
    if (key === this.chipKey) return; this.chipKey = key;
    let missing = 0; if (len > 1) for (const g of this.engine.gaps(this.tf, 0, len)) if (g.kind === 'missing') missing++;
    const parts: string[] = [];
    if (c.duplicates) parts.push(`${c.duplicates} dup`); if (c.outOfOrder) parts.push(`${c.outOfOrder} ooo`); const late = c.patches + c.inserts; if (late) parts.push(`${late} late`);
    if (missing) parts.push(`${missing} gap${missing > 1 ? 's' : ''}`); if (c.reconnects) parts.push(`${c.reconnects} reconnect${c.reconnects > 1 ? 's' : ''}`);
    this.ui.setChip(parts.join(' · '));
  }
  private tickClock(): void { this.updatePill(); this.dirtyS = this.dirtyS || this.conn() !== 'live'; this.dirtyO = true; this.request(); }
  private reportView(): void {
    if (!this.store.length) return; const ts = this.ts, vr = visibleRange(ts, this.store.length);
    const rep: ViewReport = { symbol: this.symbol, tf: this.tf, fromT: timeAtIndex(this.store, Math.max(0, indexAtX(ts, 0))), toT: timeAtIndex(this.store, Math.min(this.store.length - 1, indexAtX(ts, this.layout.plotW))), bars: Math.max(0, vr.last - vr.first + 1), crosshair: this.crosshair.active ? { t: this.crosshair.time, price: this.crosshair.price } : null, state: this.conn() };
    const sig = `${rep.symbol}|${rep.tf}|${Math.round(rep.fromT / 1000)}|${Math.round(rep.toT / 1000)}|${rep.crosshair ? Math.round(rep.crosshair.t / 1000) + ':' + rep.crosshair.price.toFixed(6) : ''}|${rep.state}`;
    if (sig !== this.lastViewSent) { this.lastViewSent = sig; this.emit('view', rep); }
  }
  private every(ms: number, fn: () => void): void { this.timers.add(setInterval(fn, ms)); }
  private markAll(): void { this.dirtyS = this.dirtyO = true; this.request(); }
  private markO(): void { this.dirtyO = true; this.request(); }
  private request(): void { if (this.destroyed || this.raf) return; this.raf = requestAnimationFrame(() => this.frame()); }
  private emit<K extends keyof ChartEvents>(evt: K, payload: ChartEvents[K]): void { const s = this.listeners.get(evt); if (s) for (const fn of s) (fn as Handler<K>)(payload); }

  // ---------- frame ----------
  private frame(): void {
    this.raf = 0; if (this.destroyed) return; this.perf.wakeups++;
    const now = this.now(), l = this.layout; let drew = false, t0 = 0;
    if (this.resizePending) {
      this.resizePending = false; const dpr = Math.min(3, window.devicePixelRatio || 1), w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight);
      if (w !== l.width || h !== l.height || dpr !== l.dpr) {
        l.width = w; l.height = h; l.dpr = dpr; l.axisH = this.renderer.axisH;
        for (const c of [this.cs, this.co]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
        this.dirtyS = this.dirtyO = true;
      }
    }
    if (l.width === 0) return;
    const len = this.store.length;
    // gutter width is stable: it only grows during a symbol session, so the plot never jumps
    l.gutterW = this.renderer.gutterWidth(this.gutterChars); l.plotW = Math.max(40, l.width - l.gutterW); l.plotH = Math.max(40, l.height - l.axisH);
    this.view = resizeView(this.view, len, l.plotW);
    const ts = this.ts; ts.plotW = l.plotW; ts.barSpacing = this.view.barSpacing; ts.rightEdge = this.view.rightEdge;
    const vr = visibleRange(ts, len, this.vr); const ready = len > 0 && this.stateMsg === null;
    if (len > 0 && fitRange(this.store, vr.first, vr.last, this.fit)) {
      const ps = makePriceScale(this.fit.lo, this.fit.hi, 0, l.plotH, { log: this.opts.log }); Object.assign(this.psCache, ps);
      const step = niceTicks(ps.lo, ps.hi, Math.max(2, Math.floor(l.plotH / 54)), ps.log, this.ticks); this.decimals = decimalsForStep(step);
      const chars = formatPrice(Math.max(Math.abs(ps.lo), Math.abs(ps.hi)), this.decimals + 1).length; if (chars > this.gutterChars) { this.gutterChars = chars; this.resizePending = false; l.gutterW = this.renderer.gutterWidth(chars); l.plotW = Math.max(40, l.width - l.gutterW); ts.plotW = l.plotW; this.dirtyS = this.dirtyO = true; }
    }
    this.sf.first = vr.first; this.sf.last = vr.last; this.sf.tickDecimals = this.decimals; this.sf.ready = ready; this.sf.ps = this.psCache; this.sf.tfMs = this.store.tfMs; this.of.ps = this.psCache; this.of.decimals = this.decimals; this.of.ready = ready;
    const st = this.conn();
    if (this.dirtyS) {
      axisLabels(this.store, ts, this.tz, LABEL_PX, this.labels);
      let n = 0; if (len > 0) for (const g of this.engine.gaps(this.tf, vr.first, vr.last + 1)) { const prev = this.store.lowerBound(g.fromT) - 1; if (prev < 0 || prev + 1 >= len) continue; const m = this.gapMarks[n] ?? (this.gapMarks[n] = { prev: 0, next: 0, kind: 'missing', missing: 0 }); m.prev = prev; m.next = prev + 1; m.kind = g.kind; m.missing = g.missingBars; n++; }
      this.sf.gapCount = n;
      const lastT = len ? this.store.time(len - 1) : 0;
      this.sf.forming = len > 0 && lastT + this.store.tfMs > now ? len - 1 : -1;
      this.sf.dimmed = st === 'reconnecting' || st === 'closed' || st === 'error';
      if (len) { this.sf.lastClose = this.store.close(len - 1); this.sf.lastUp = this.store.close(len - 1) >= this.store.open(len - 1); }
      this.sf.layout = l; this.of.layout = l; this.sf.ts = ts; this.of.ts = ts;
      t0 = performance.now(); this.renderer.drawStatic(this.sf); this.dirtyS = false; this.dirtyO = true; drew = true;
      this.perf.staticDraws++; this.perf.barsLast = Math.max(0, vr.last - vr.first + 1); this.perf.barsTotal += this.perf.barsLast;
    }
    // flashes + offline marks
    const ig = this.engine.integrity;
    if (ig.version !== this.integritySeen) { this.integritySeen = ig.version; const ev = ig.recent(now - FLASH_MS); if (ev.some((e) => (e.type === 'patch' || e.type === 'insert') && e.tf === this.tf)) this.flashUntil = now + FLASH_MS; }
    let fc = 0;
    if (now < this.flashUntil) for (const e of ig.recent(now - FLASH_MS)) { if ((e.type !== 'patch' && e.type !== 'insert') || e.tf !== this.tf) continue; const idx = this.store.indexOf(e.t); if (idx < 0) continue; const m = this.flashes[fc] ?? (this.flashes[fc] = { index: 0, alpha: 0 }); m.index = idx; m.alpha = this.reduced ? 0.4 : 1 - (now - e.at) / FLASH_MS; fc++; }
    this.of.flashCount = fc;
    let oc = 0;
    if (len > 0) for (const w of ig.windows) { const x0 = xOfIndex(ts, indexAtTime(this.store, w.start)), x1 = xOfIndex(ts, indexAtTime(this.store, w.end ?? now)); if (x1 < 0 || x0 > l.plotW) continue; const m = this.offline[oc] ?? (this.offline[oc] = { x0: 0, x1: 0, text: '' }); m.x0 = x0; m.x1 = x1; m.text = `offline ${formatDuration((w.end ?? now) - w.start)}`; oc++; }
    this.of.offlineCount = oc;
    if (this.dirtyO) {
      this.of.annotations = this.annotationList(); this.of.focusRing = this.focusRing; this.of.legend.index = this.crosshair.active ? this.crosshair.index : len - 1; this.of.crosshair = this.crosshair; this.of.measure = this.meas;
      if (!drew) t0 = performance.now(); this.renderer.drawOverlay(this.of); this.dirtyO = false; drew = true; this.perf.overlayDraws++;
    }
    if (drew) { const ms = performance.now() - t0; this.perf.frames++; this.perf.drawMsTotal += ms; this.perf.drawMsLast = ms; if (ms > this.perf.drawMsMax) this.perf.drawMsMax = ms; }
    this.ui.showJump(!this.view.followLive && len > 0); this.ui.layout(l.plotW);
    if (now < this.flashUntil && !this.reduced) { this.dirtyO = true; this.request(); } // animate only while a flash is alive, then the loop sleeps
    else if (now < this.flashUntil) { this.dirtyO = true; setTimeoutOnce(this, () => { this.dirtyO = true; this.request(); }, this.flashUntil - now + 20); }
  }
}
function setTimeoutOnce(c: Chart, fn: () => void, ms: number): void { const t = setTimeout(() => { (c as unknown as { timers: Set<unknown> }).timers.delete(t); fn(); }, ms); (c as unknown as { timers: Set<unknown> }).timers.add(t); }
