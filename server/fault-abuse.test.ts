import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hub } from './hub';
import { createApp, type App } from './app';
import { MockFeed } from '../adapters/mock-feed';
import { FaultInjector } from '../adapters/fault-injector';

// Production defaults on purpose: 10 s cooldown, 6 drops/skips per 10 minutes for everyone, X-Forwarded-For believed from the right only.
let app: App, hub: Hub, base: string, upstream = 0;
beforeAll(async () => {
  const feed = new MockFeed({ symbols: [{ symbol: 'X/USD', start: 100 }], tickMs: 50 }); const orig = feed.history.bind(feed); feed.history = (...a: Parameters<typeof orig>) => { upstream++; return orig(...a); };
  const inj = new FaultInjector(feed); hub = new Hub([{ id: 'live', kind: 'live', symbols: ['X/USD'], feed: inj, faults: inj }]);
  app = createApp({ hub, staticRoot: '/nonexistent', debugFaults: true }); hub.start(); base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
});
afterAll(async () => { await app.close(); });
const fault = (body: unknown, xff?: string) => fetch(base + '/api/debug/fault', { method: 'POST', headers: { 'content-type': 'application/json', ...(xff ? { 'x-forwarded-for': xff } : {}) }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() as any }));

describe('fault endpoint abuse resistance', () => {
  it('a 1 ms drop is stretched to the minimum and keeps the guard closed for the cooldown', async () => {
    const r = await fault({ action: 'drop', symbol: 'X/USD', ms: 1 }); expect(r.status).toBe(200); expect(r.body.detail).toContain('1000 ms');
    const again = await fault({ action: 'drop', symbol: 'X/USD', ms: 1 }); expect(again.status).toBe(429); expect(again.body.error.code).toBe('fault_in_progress');
    expect(hub.faultBusyUntil - Date.now()).toBeGreaterThan(8000);
  });
  it('rotating a spoofed leftmost X-Forwarded-For does not buy more rate limit (only the rightmost, proxy-added hop counts)', async () => {
    let rate = 0; for (let i = 0; i < 20; i++) { const r = await fault({ action: 'burst', symbol: 'X/USD' }, `10.0.0.${i}, 203.0.113.9`); if (r.status === 429 && r.body.error.code === 'rate_limited') rate++; }
    expect(rate).toBeGreaterThan(0);
  });
  it('drops and skips share one budget across all clients, so credits cannot be burned from many IPs', async () => {
    hub.faultStarts = Array.from({ length: hub.faultBudget }, () => Date.now()); hub.faultBusyUntil = 0;
    const before = upstream; const r = await fault({ action: 'skip', symbol: 'X/USD', ms: 1000 }, '198.51.100.77');
    expect(r.status).toBe(429); expect(r.body.error.code).toBe('fault_budget'); expect(upstream).toBe(before);
  });
});
