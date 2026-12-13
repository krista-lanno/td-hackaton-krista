import type { Gap } from './types';

export type IntegrityEventType = 'duplicate' | 'out_of_order' | 'patch' | 'insert' | 'reconnect' | 'backfill';
export interface IntegrityEvent { type: IntegrityEventType; at: number; t: number; tf?: string }
export interface IntegrityCounters { duplicates: number; outOfOrder: number; patches: number; inserts: number; reconnects: number; backfills: number }
export interface ReconnectWindow { start: number; end: number | null; reason?: string }
export type GapKind = 'missing' | 'closure';
export interface ClassifiedGap extends Gap { kind: GapKind }
export interface GapPolicy {
  /** 'always-open' = every hole is a data problem (crypto, mock). 'heuristic' = weekends and long intraday holes are market closures. */
  sessions: 'always-open' | 'heuristic';
  closureMinMs: number;
}
export const DEFAULT_GAP_POLICY: GapPolicy = { sessions: 'heuristic', closureMinMs: 3 * 3_600_000 };

const CRYPTO = new Set(['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'LTC', 'BNB', 'ADA', 'DOT', 'AVAX']);
/** Crypto and simulated symbols never close, so every hole in them is a data problem. Shared by server and browser so both classify the same hole the same way. */
export function gapPolicyFor(symbol: string, kind: 'live' | 'simulated' = symbol.startsWith('SIM:') ? 'simulated' : 'live'): GapPolicy {
  const base = symbol.replace(/^SIM:/, '').split('/')[0];
  return kind === 'simulated' || CRYPTO.has(base) ? { sessions: 'always-open', closureMinMs: 0 } : DEFAULT_GAP_POLICY;
}

/** Heuristic, documented as such: we have no exchange calendar. Weekend-only holes and intraday holes >= closureMinMs are closures. */
export function classifyGap(g: Gap, tfMs: number, p: GapPolicy): ClassifiedGap {
  let kind: GapKind = 'missing';
  if (p.sessions === 'heuristic' && g.missingBars > 0) {
    let weekend = g.missingBars <= 400;
    for (let k = 0; weekend && k < g.missingBars; k++) { const d = new Date(g.fromT + k * tfMs).getUTCDay(); if (d !== 0 && d !== 6) weekend = false; }
    const long = tfMs <= 3_600_000 && g.missingBars * tfMs >= p.closureMinMs;
    if (weekend || long) kind = 'closure';
  }
  return { ...g, kind };
}

/** Quiet real symbols (FX at off-hours, thin equities) legitimately tick every few seconds, so live feeds get a longer stale threshold than the 1 Hz simulator. */
export function staleMsFor(symbol: string): number { return symbol.startsWith('SIM:') ? 5000 : 20_000; }

export interface FeedStatusLike { status: string; at: number; detail?: string }
export type ConnectionState = 'live' | 'stale' | 'quiet' | 'reconnecting' | 'connecting' | 'closed' | 'error';
/** How long a freshly live feed may take to deliver its first tick before we stop saying "connecting". */
export const FIRST_TICK_GRACE_MS = 6000;
/** A symbol with sessions (FX, equities) that has been silent this long outside a weekend is reported stale, not just quiet. */
export const QUIET_LIMIT_MS = 10 * 60_000;
/** Coarse and documented as such: Saturday and Sunday (UTC) are treated as "market likely closed" for symbols that have sessions. */
export const weekendLikely = (t: number): boolean => { const d = new Date(t).getUTCDay(); return d === 0 || d === 6; };
/**
 * The pill's state. Connected and healthy but silent is NOT "connecting": for always-open symbols (crypto, simulator) that silence is a problem
 * ("stale"); for symbols with sessions (FX, equities) it is normal off hours ("quiet"), which is neither a warning nor a fault.
 */
export function connectionState(status: FeedStatusLike | null, lastTickAt: number | null, now: number, staleMs = 5000, sessions: GapPolicy['sessions'] = 'always-open'): ConnectionState {
  if (!status) return 'connecting';
  const s = status.status;
  if (s === 'reconnecting' || s === 'connecting' || s === 'closed' || s === 'error') return s;
  if (lastTickAt === null) {
    const up = now - status.at;
    if (sessions === 'heuristic') return up < FIRST_TICK_GRACE_MS ? 'connecting' : 'quiet';
    return up < Math.max(FIRST_TICK_GRACE_MS, staleMs) ? 'connecting' : 'stale';
  }
  const age = now - lastTickAt;
  if (age <= staleMs) return 'live';
  return sessions === 'heuristic' && (weekendLikely(now) || age < QUIET_LIMIT_MS) ? 'quiet' : 'stale';
}

/** Ring-buffered integrity bookkeeping. The renderer reads it, the agent API serialises summary(). */
export class IntegrityLog {
  readonly counters: IntegrityCounters = { duplicates: 0, outOfOrder: 0, patches: 0, inserts: 0, reconnects: 0, backfills: 0 };
  readonly windows: ReconnectWindow[] = [];
  lastTickAt: number | null = null;
  lastStatus: FeedStatusLike | null = null;
  version = 0;
  private ring: IntegrityEvent[] = [];
  private head = 0;
  constructor(private readonly maxEvents = 500, private readonly maxWindows = 50) {}

  record(type: IntegrityEventType, t: number, at: number, tf?: string): void {
    const c = this.counters;
    if (type === 'duplicate') c.duplicates++; else if (type === 'out_of_order') c.outOfOrder++; else if (type === 'patch') c.patches++;
    else if (type === 'insert') c.inserts++; else if (type === 'backfill') c.backfills++;
    const e: IntegrityEvent = { type, at, t, tf };
    if (this.ring.length < this.maxEvents) this.ring.push(e); else { this.ring[this.head] = e; this.head = (this.head + 1) % this.maxEvents; }
    this.version++;
  }
  noteTick(at: number): void { this.lastTickAt = at; }
  /** Status transitions open and close reconnect windows. */
  noteStatus(s: FeedStatusLike): void {
    this.lastStatus = s;
    const open = this.windows.length ? this.windows[this.windows.length - 1] : null;
    if (s.status === 'reconnecting' || s.status === 'error') {
      if (!open || open.end !== null) {
        this.windows.push({ start: s.at, end: null, reason: s.detail }); this.counters.reconnects++;
        if (this.windows.length > this.maxWindows) this.windows.shift();
      }
    } else if (s.status === 'live' && open && open.end === null) open.end = s.at;
    this.version++;
  }
  /** Events with at >= sinceAt, oldest first. */
  recent(sinceAt: number): IntegrityEvent[] { return this.ring.filter((e) => e.at >= sinceAt).sort((a, b) => a.at - b.at); }
  state(now: number, staleMs?: number, sessions?: GapPolicy['sessions']): ConnectionState { return connectionState(this.lastStatus, this.lastTickAt, now, staleMs, sessions); }
}
