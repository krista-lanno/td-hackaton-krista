export type Timeframe = '1m' | '5m' | '15m' | '1h' | '1d';
export const TF_MS: Record<Timeframe, number> = {
  '1m': 60_000, '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '1d': 86_400_000,
};
export const TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '1h', '1d'];

/** A raw feed event. ts is epoch ms UTC. */
export interface Tick { symbol: string; ts: number; price: number; volume?: number }

/** A bar as a plain record. t = bucket start (epoch ms UTC). first/last = ts of first/last tick merged. */
export interface Bar {
  t: number; o: number; h: number; l: number; c: number; v: number;
  first: number; last: number;
}

export type UpsertOp = 'append' | 'insert' | 'patch' | 'noop';
export interface UpsertResult { op: UpsertOp; index: number }

export interface Gap { fromT: number; toT: number; missingBars: number }

/**
 * Where a bar's data came from. 'history' = REST candles, 'live' = built from streamed ticks, 'backfill' = REST candles merged in after a
 * reconnect to fill a window the stream missed. `source` is the origin of the MOST RECENT data merged into the bar.
 */
export type BarSource = 'history' | 'live' | 'backfill';
export const SRC_HISTORY = 0, SRC_LIVE = 1, SRC_BACKFILL = 2;
export const SOURCE_NAMES: BarSource[] = ['history', 'live', 'backfill'];

/** Per-bar provenance. Agents should treat `confidence: 'reduced'` bars (patched, backfilled or with late ticks) with lower confidence. */
export interface Provenance {
  source: BarSource;
  /** Live ticks merged into this bar. 0 for bars that only came from REST history. */
  ticks: number;
  /** Timestamps of the first and last live tick, or null when no live tick was merged. */
  firstTick: number | null; lastTick: number | null;
  /** Ticks that arrived late (after a newer bar existed, or older than the bar's latest tick). */
  lateTicks: number;
  /** Exact duplicates of this bar's ticks that were dropped. */
  duplicates: number;
  /** The bar was changed after it had closed (late tick, backfill or history reload altered it). */
  patched: boolean;
  /** A backfill touched this bar at some point. */
  backfilled: boolean;
  confidence: 'normal' | 'reduced';
}
