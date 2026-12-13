import { describe, it, expect, vi, afterEach } from 'vitest';
import { TwelveDataFeed, type WebSocketLike } from './twelvedata';

afterEach(() => vi.useRealTimers());
class FakeWS implements WebSocketLike {
  static all: FakeWS[] = []; readyState = 0; sent: string[] = []; url: string;
  onopen: WebSocketLike['onopen'] = null; onmessage: WebSocketLike['onmessage'] = null; onclose: WebSocketLike['onclose'] = null; onerror: WebSocketLike['onerror'] = null;
  constructor(url: string) { this.url = url; FakeWS.all.push(this); }
  send(d: string) { this.sent.push(d); } close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.({}); } msg(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); } drop() { this.readyState = 3; this.onclose?.({}); }
}
const mk = (extra = {}) => { FakeWS.all = []; let now = 1_000_000; const f = new TwelveDataFeed({ apiKey: 'SECRETKEY', WebSocketImpl: FakeWS, now: () => now, random: () => 0.5, ...extra }); return { f, adv: (ms: number) => { now += ms; vi.advanceTimersByTime(ms); } }; };

describe('TwelveDataFeed', () => {
  it('subscribes, parses price events (unix seconds), heartbeats', () => {
    vi.useFakeTimers(); const { f, adv } = mk(); const ticks: unknown[] = []; f.onTick((t) => ticks.push(t)); f.subscribe(['EUR/USD', 'AAPL']); f.connect();
    const ws = FakeWS.all[0]; ws.open();
    expect(JSON.parse(ws.sent[0])).toEqual({ action: 'subscribe', params: { symbols: 'EUR/USD,AAPL' } });
    ws.msg({ event: 'price', symbol: 'EUR/USD', timestamp: 1767614400, price: '1.0831' }); ws.msg({ event: 'price', symbol: 'X', timestamp: 1, price: 'abc' });
    expect(ticks).toEqual([{ symbol: 'EUR/USD', ts: 1767614400000, price: 1.0831, volume: 0 }]);
    adv(10_000); expect(ws.sent).toContain('{"action":"heartbeat"}'); f.close(); expect(vi.getTimerCount()).toBe(0);
  });
  it('minute-quantized upstream timestamps: ticks are stamped with arrival time once detected, so repeated prices are not duplicates', () => {
    vi.useFakeTimers(); const { f, adv } = mk(); const ticks: Array<{ ts: number; price: number }> = []; f.onTick((t) => ticks.push(t)); f.subscribe(['BTC/USD', 'AAPL']); f.connect();
    const ws = FakeWS.all[0]; ws.open(); const MIN = 1767614400; // one fixed upstream minute stamp for everything
    for (let i = 0; i < 8; i++) { ws.msg({ event: 'price', symbol: 'BTC/USD', timestamp: MIN, price: '100' }); adv(1500); }
    expect(ticks.slice(0, 4).every((t) => t.ts === MIN * 1000)).toBe(true); // before detection: upstream value kept
    expect(new Set(ticks.slice(5).map((t) => t.ts)).size).toBe(ticks.slice(5).length); // after: unique arrival times
    expect(ticks.at(-1)!.ts).not.toBe(MIN * 1000);
    expect((f.debug() as { coarseTimestampSymbols: string[] }).coarseTimestampSymbols).toEqual(['BTC/USD']);
    // a symbol with proper second resolution is never touched
    for (let i = 0; i < 25; i++) { ws.msg({ event: 'price', symbol: 'AAPL', timestamp: MIN + i, price: '1' }); adv(1000); }
    expect(ticks.filter((t, i) => i >= 8).every((t, i) => t.ts === (MIN + i) * 1000)).toBe(true);
    f.close();
  });
  it('reconnects with backoff + jitter, resubscribes, and reports status transitions', () => {
    vi.useFakeTimers(); const { f, adv } = mk(); const st: string[] = []; f.onStatus((s) => st.push(s.status)); f.subscribe(['AAPL']); f.connect();
    FakeWS.all[0].open(); FakeWS.all[0].drop(); expect(st.at(-1)).toBe('reconnecting'); expect(FakeWS.all).toHaveLength(1);
    adv(1000); expect(FakeWS.all).toHaveLength(2); // base 1000 * (0.5 + 0.5*0.5) = 750 ms
    FakeWS.all[1].drop(); adv(1499); expect(FakeWS.all).toHaveLength(2); adv(1); expect(FakeWS.all).toHaveLength(3); // second attempt: 2000 * 0.75 = 1500
    FakeWS.all[2].open(); expect(JSON.parse(FakeWS.all[2].sent[0]).params.symbols).toBe('AAPL'); expect(st.at(-1)).toBe('live'); f.close();
  });
  it('detects a silent socket and reconnects', () => {
    vi.useFakeTimers(); const { f, adv } = mk(); f.connect(); FakeWS.all[0].open(); adv(40_000); expect(FakeWS.all.length).toBeGreaterThanOrEqual(1); adv(2000); expect(FakeWS.all.length).toBeGreaterThanOrEqual(2); f.close();
  });
  it('REST: parses time_series, never leaks the key, rate-limits to the plan', async () => {
    vi.useFakeTimers(); const urls: string[] = [];
    const fetchImpl = (async (u: string) => { urls.push(u); return { status: 200, json: async () => ({ status: 'ok', values: [{ datetime: '2026-01-05 10:01:00', open: '2', high: '3', low: '1', close: '2.5', volume: '7' }, { datetime: '2026-01-05 10:00:00', open: '1', high: '2', low: '1', close: '2', volume: '5' }] }) }; }) as unknown as typeof fetch;
    const { f, adv } = mk({ fetchImpl, creditsPerMin: 2 });
    const bars = await f.history('AAPL', '1m', { limit: 2 }); expect(bars.map((b) => b.t)).toEqual([Date.UTC(2026, 0, 5, 10, 0), Date.UTC(2026, 0, 5, 10, 1)]); expect(bars[0].v).toBe(5);
    await f.history('AAPL', '5m', {}); let third = false; const p = f.history('AAPL', '1h', {}).then(() => { third = true; });
    await vi.advanceTimersByTimeAsync(100); expect(third).toBe(false); adv(60_000); await vi.advanceTimersByTimeAsync(10); await p; expect(third).toBe(true); expect(urls).toHaveLength(3);
    f.close();
  });
  it('REST error messages are surfaced without the key', async () => {
    const fetchImpl = (async () => ({ status: 401, json: async () => ({ code: 401, status: 'error', message: 'bad apikey SECRETKEY' }) })) as unknown as typeof fetch;
    const { f } = mk({ fetchImpl }); await expect(f.history('X', '1m', {})).rejects.toThrow(/401 bad apikey \*\*\*/); f.close();
  });
});
