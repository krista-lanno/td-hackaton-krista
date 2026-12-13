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
