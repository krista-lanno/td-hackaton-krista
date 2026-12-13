import { describe, expect, it } from 'vitest';
import { classifyGap, gapPolicyFor } from './integrity';

describe('gap policy per symbol', () => {
  const sunday = Date.UTC(2026, 11, 13, 9, 30); // a Sunday
  const hole = { fromT: sunday, toT: sunday + 120_000, missingBars: 2 };
  it('simulated and crypto symbols never close: a Sunday hole is a data problem', () => {
    expect(classifyGap(hole, 60_000, gapPolicyFor('SIM:EUR/USD')).kind).toBe('missing');
    expect(classifyGap(hole, 60_000, gapPolicyFor('BTC/USD')).kind).toBe('missing');
    expect(classifyGap(hole, 60_000, gapPolicyFor('ETH/BTC')).kind).toBe('missing');
  });
  it('FX and equities use the weekend heuristic: the same hole on a Sunday is a closure', () => {
    expect(classifyGap(hole, 60_000, gapPolicyFor('EUR/USD')).kind).toBe('closure');
    expect(classifyGap(hole, 60_000, gapPolicyFor('AAPL')).kind).toBe('closure');
  });
  it('a hole in the middle of a weekday is missing for everything', () => {
    const wed = Date.UTC(2026, 11, 9, 10, 0); const h = { fromT: wed, toT: wed + 120_000, missingBars: 2 };
    expect(classifyGap(h, 60_000, gapPolicyFor('EUR/USD')).kind).toBe('missing');
  });
});

import { connectionState, FIRST_TICK_GRACE_MS, QUIET_LIMIT_MS } from './integrity';
describe('connection state: connected but silent is not "connecting"', () => {
  const T = Date.UTC(2026, 0, 7, 12, 0), SUN = Date.UTC(2026, 0, 4, 12, 0), live = (at: number) => ({ status: 'live', at });
  it('no status yet is connecting; a fresh live feed gets a short grace period for its first tick', () => {
    expect(connectionState(null, null, T)).toBe('connecting');
    expect(connectionState(live(T - 1000), null, T, 20_000, 'heuristic')).toBe('connecting');
    expect(connectionState(live(T - 1000), null, T, 20_000, 'always-open')).toBe('connecting');
  });
  it('an always-open symbol (crypto, simulator) that stays silent is stale, a real problem', () => {
    expect(connectionState(live(T - 30_000), null, T, 20_000, 'always-open')).toBe('stale');
    expect(connectionState(live(T - 60_000), T - 25_000, T, 20_000, 'always-open')).toBe('stale');
    expect(connectionState(live(T - 60_000), T - 2_000, T, 20_000, 'always-open')).toBe('live');
  });
  it('a symbol with sessions (FX, equities) that is silent is quiet, not connecting and not a fault', () => {
    expect(connectionState(live(T - FIRST_TICK_GRACE_MS - 1), null, T, 20_000, 'heuristic')).toBe('quiet');
    expect(connectionState(live(T - 60_000), T - 90_000, T, 20_000, 'heuristic')).toBe('quiet');
    expect(connectionState(live(SUN - 60_000), SUN - 3 * 3_600_000, SUN, 20_000, 'heuristic')).toBe('quiet'); // weekend: normal for hours
  });
  it('but a sessions symbol silent for a long time on a weekday is stale', () => {
    expect(connectionState(live(T - 3_600_000), T - QUIET_LIMIT_MS - 1000, T, 20_000, 'heuristic')).toBe('stale');
  });
  it('feed-level problems always win over quiet', () => {
    for (const s of ['reconnecting', 'closed', 'error', 'connecting']) expect(connectionState({ status: s, at: T - 60_000 }, null, T, 20_000, 'heuristic')).toBe(s);
  });
});
