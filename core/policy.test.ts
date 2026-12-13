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
