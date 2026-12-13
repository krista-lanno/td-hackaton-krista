import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hub } from './hub';
import { createApp, type App } from './app';
import { MockFeed } from '../adapters/mock-feed';
import { FaultInjector } from '../adapters/fault-injector';

let app: App, hub: Hub, base: string;
beforeAll(async () => {
  const inj = new FaultInjector(new MockFeed({ symbols: [{ symbol: 'X/USD', start: 100 }], tickMs: 50 }));
  hub = new Hub([{ id: 'live', kind: 'live', symbols: ['X/USD'], feed: inj, faults: inj }]);
  hub.faultMinGapMs = 0; hub.faultBudget = 1000; // these tests exercise the faults themselves; the cooldown and budget have their own test file
  app = createApp({ hub, staticRoot: '/nonexistent', debugFaults: true }); hub.start(); base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
});
afterAll(async () => { await app.close(); });
const fault = (body: unknown) => fetch(base + '/api/debug/fault', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
const integrity = () => fetch(base + '/api/integrity?symbol=X/USD').then((r) => r.json());
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('POST /api/debug/fault: faults are injected on the relayed stream and visible through the agent API', () => {
  it('duplicate burst shows up as dropped duplicates', async () => {
    await wait(2500); const before = (await integrity()).duplicates_dropped;
    const r = await fault({ action: 'duplicate', symbol: 'X/USD' }); expect(r.status).toBe(200); expect(r.body.scope).toContain('all viewers');
    expect((await integrity()).duplicates_dropped).toBeGreaterThan(before);
  });
  it('late patch is counted as a late patch', async () => {
    const before = (await integrity()); await fault({ action: 'late_patch', symbol: 'X/USD' });
    const after = await integrity(); expect(after.late_patches + after.late_inserts).toBeGreaterThan(before.late_patches + before.late_inserts);
  });
  it('drop connection: feed goes reconnecting, then comes back and a reconnect window is recorded', async () => {
    await fault({ action: 'drop', symbol: 'X/USD', ms: 300 }); await wait(100);
    expect((await integrity()).feed_state).toBe('reconnecting');
    await wait(1100); const i = await integrity(); expect(i.reconnects).toBeGreaterThanOrEqual(1); expect(i.reconnect_windows.length).toBeGreaterThanOrEqual(1);
  });
  it('rejects unknown actions and symbols, and is rate limited', async () => {
    expect((await fault({ action: 'explode', symbol: 'X/USD' })).body.error.field).toBe('action');
    expect((await fault({ action: 'burst', symbol: 'NOPE' })).status).toBe(404);
    let limited = false; for (let i = 0; i < 20; i++) if ((await fault({ action: 'burst', symbol: 'X/USD' })).status === 429) { limited = true; break; }
    expect(limited).toBe(true);
  });
});
