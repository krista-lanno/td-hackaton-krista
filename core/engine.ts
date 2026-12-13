import { Aggregator, type TickResult } from './aggregator';
import { AnnotationStore } from './annotations';
import { DEFAULT_GAP_POLICY, IntegrityLog, classifyGap, type ClassifiedGap, type FeedStatusLike, type GapPolicy } from './integrity';
import { SeriesStore } from './series';
import { SRC_BACKFILL, SRC_HISTORY, TF_MS, TIMEFRAMES, type Bar, type Tick, type Timeframe } from './types';

export interface EngineOptions { maxBars?: number; gapPolicy?: GapPolicy; clock?: () => number }
export interface EnginePush { duplicate: boolean; outOfOrder: boolean; results: Array<{ tf: Timeframe } & TickResult> }

/**
 * Per-symbol chart engine: one store + aggregator per timeframe, integrity log, annotations.
 * Pure state, no DOM, no Node. Runs in the browser and in the server (agent API) unchanged.
 */
export class Engine {
  readonly stores = {} as Record<Timeframe, SeriesStore>;
  private aggs = {} as Record<Timeframe, Aggregator>;
  readonly integrity: IntegrityLog;
  readonly annotations: AnnotationStore;
  readonly gapPolicy: GapPolicy;
  private newestTs = -Infinity;
  private clock: () => number;
  /** Bumped on any data change; renderers compare against their last drawn version. */
  version = 0;

  constructor(readonly symbol: string, opts: EngineOptions = {}) {
    this.clock = opts.clock ?? Date.now;
    this.gapPolicy = opts.gapPolicy ?? DEFAULT_GAP_POLICY;
    this.integrity = new IntegrityLog();
    this.annotations = new AnnotationStore(200, this.clock);
    for (const tf of TIMEFRAMES) { this.stores[tf] = new SeriesStore(TF_MS[tf], opts.maxBars ?? 20_000); this.aggs[tf] = new Aggregator(this.stores[tf]); }
  }

  /** Merge history/backfill bars (REST). Bars without first/last get their bucket start. */
  setHistory(tf: Timeframe, bars: Array<Omit<Bar, 'first' | 'last'> & Partial<Bar>>, isBackfill = false): void {
    const s = this.stores[tf], now = this.clock();
    for (const b of bars) {
      // REST bars have no tick times, so `last` defaults to the bucket start and could never beat a live tick: a backfill could not correct the close of the
      // bar where an outage began. A backfilled bar whose bucket has ended is final, so it is stamped with the bucket's last millisecond and its close wins.
      // A bar that is still forming keeps `last` = t (REST's partial close must not override newer live ticks). Initial history keeps the old behaviour.
      const closed = isBackfill && b.t + s.tfMs <= now && (b.last === undefined || b.last === b.t);
      s.upsert({ ...b, first: b.first ?? b.t, last: closed ? b.t + s.tfMs - 1 : b.last ?? b.t } as Bar, false, isBackfill ? SRC_BACKFILL : SRC_HISTORY);
    }
    if (isBackfill) this.integrity.record('backfill', bars.length ? bars[bars.length - 1].t : 0, this.clock(), tf);
    this.version++;
  }

  push(tick: Tick): EnginePush {
    const now = this.clock();
    const out: EnginePush = { duplicate: false, outOfOrder: false, results: [] };
    const outOfOrder = tick.ts < this.newestTs;
    for (const tf of TIMEFRAMES) {
      const r = this.aggs[tf].push(tick);
      if (r.duplicate) { out.duplicate = true; continue; }
      out.results.push({ tf, ...r });
      if (r.op === 'patch' && r.late) this.integrity.record('patch', this.stores[tf].time(r.index), now, tf);
      else if (r.op === 'insert') this.integrity.record('insert', this.stores[tf].time(r.index), now, tf);
    }
    if (out.duplicate) { this.integrity.record('duplicate', tick.ts, now); return out; }
    if (outOfOrder) { out.outOfOrder = true; this.integrity.record('out_of_order', tick.ts, now); } else this.newestTs = tick.ts;
    this.integrity.noteTick(now);
    this.version++;
    return out;
  }

  noteStatus(s: FeedStatusLike): void { this.integrity.noteStatus(s); }

  gaps(tf: Timeframe, i0 = 0, i1 = this.stores[tf].length): ClassifiedGap[] {
    const s = this.stores[tf];
    return s.gaps(i0, i1).map((g) => classifyGap(g, s.tfMs, this.gapPolicy));
  }
}
