import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hub } from './hub';
import { createApp, type App } from './app';
import { MockFeed } from '../adapters/mock-feed';
import { FaultInjector } from '../adapters/fault-injector';

let app: App, base: string;
beforeAll(async () => {
  const inj = new FaultInjector(new MockFeed({ symbols: [{ symbol: 'X/USD', start: 100 }], tickMs: 50 }));
  const hub = new Hub([{ id: 'live', kind: 'live', symbols: ['X/USD'], feed: inj, faults: inj }]);
  hub.faultMinGapMs = 0;
  app = createApp({ hub, staticRoot: '/nonexistent', debugFaults: true }); hub.start(); base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
});
afterAll(async () => { await app.close(); });
const fault = (body: unknown) => fetch(base + '/api/debug/fault', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() as any }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('shared-stream guard: a drop or skip silences everyone, so only one runs at a time', () => {
  it('a second skip or drop is refused with the time left; instant faults still work; it frees up afterwards', async () => {
    expect((await fault({ action: 'skip', symbol: 'X/USD', ms: 1200 })).status).toBe(200);
    const second = await fault({ action: 'drop', symbol: 'X/USD' });
    expect(second.status).toBe(429); expect(second.body.error.code).toBe('fault_in_progress'); expect(second.body.error.message).toContain('skipped interval');
    expect((await fault({ action: 'duplicate', symbol: 'X/USD' })).status).toBe(200);
    await wait(1300); expect((await fault({ action: 'drop', symbol: 'X/USD', ms: 200 })).status).toBe(200);
  });
});
