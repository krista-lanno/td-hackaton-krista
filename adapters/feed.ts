import type { Bar, Tick, Timeframe } from '../core/types';

export type FeedStatus = 'connecting' | 'live' | 'reconnecting' | 'closed' | 'error';
export interface StatusEvent { status: FeedStatus; at: number; detail?: string }

/** Everything upstream-specific lives behind this. Swap implementations when the official feed details arrive. */
export interface FeedAdapter {
  connect(): void;
  subscribe(symbols: string[]): void;
  unsubscribe(symbols: string[]): void;
  onTick(cb: (t: Tick) => void): () => void;
  onStatus(cb: (s: StatusEvent) => void): () => void;
  /** Historical bars, oldest first. Used for initial load and gap backfill. */
  history(symbol: string, tf: Timeframe, opts: { from?: number; to?: number; limit?: number }): Promise<Bar[]>;
  close(): void;
}

/** Optional capability: the server tells us it backfilled a window, so the consumer should re-fetch history from `from`. */
export interface ResyncCapable { onResync(cb: (tf: Timeframe, from: number) => void): () => void }
