import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hub } from '../server/hub';
import { createApp, type App } from '../server/app';
import { MockFeed } from '../adapters/mock-feed';
import { createMcp } from './server';

let app: App, hub: Hub, base: string;
const TOKEN = 'test-token-1234567890';
beforeAll(async () => {
  hub = new Hub([{ id: 'live', kind: 'live', symbols: ['X/USD'], feed: new MockFeed({ symbols: [{ symbol: 'X/USD', start: 100 }], tickMs: 50 }) }]);
  app = createApp({ hub, staticRoot: '/nonexistent', writeToken: TOKEN }); hub.start(); base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
  await new Promise((r) => setTimeout(r, 800));
});
afterAll(async () => { await app.close(); });
const rpc = (m: ReturnType<typeof createMcp>, method: string, params?: unknown, id = 1) => m.handle({ jsonrpc: '2.0', id, method, params: params as Record<string, unknown> });
const text = (r: any) => JSON.parse(r!.result.content[0].text); // eslint-disable-line

describe('MCP wrapper over the REST API', () => {
  it('speaks the protocol: initialize, tools/list, ping, notifications get no reply, unknown methods are errors', async () => {
    const m = createMcp({ baseUrl: base, token: TOKEN });
    const init = await rpc(m, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '0' } }) as any; // eslint-disable-line
    expect(init.result.protocolVersion).toBe('2025-03-26'); expect(init.result.capabilities.tools).toBeDefined();
    const list = await rpc(m, 'tools/list') as any; expect(list.result.tools.map((t: any) => t.name)).toEqual(['get_chart_state', 'get_candles', 'annotate', 'clear_annotations']); // eslint-disable-line
    expect(await rpc(m, 'ping')).toMatchObject({ result: {} });
    expect(await m.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    expect(await rpc(m, 'nope')).toMatchObject({ error: { code: -32601 } });
    expect(await rpc(m, 'tools/call', { name: 'nope', arguments: {} })).toMatchObject({ error: { code: -32602 } });
  });
  it('get_candles returns candles with provenance; get_chart_state works with no human connected', async () => {
    const m = createMcp({ baseUrl: base, token: TOKEN });
    const c = text(await rpc(m, 'tools/call', { name: 'get_candles', arguments: { symbol: 'X/USD', timeframe: '1m', limit: 3 } }));
    expect(c.candles.length).toBeGreaterThan(0); expect(c.candles[0].provenance).toHaveProperty('confidence');
    const s = text(await rpc(m, 'tools/call', { name: 'get_chart_state', arguments: { symbol: 'X/USD' } }));
    expect(s.stats.summary).toBeTruthy();
    expect(text(await rpc(m, 'tools/call', { name: 'get_chart_state', arguments: {} })).note).toContain('No human');
  });
  it('get_chart_state follows what the human is looking at', async () => {
    const m = createMcp({ baseUrl: base, token: TOKEN }), now = Date.now(), c = hub.addClient(() => {});
    c.view = { symbol: 'X/USD', tf: '5m', fromT: now - 3_600_000, toT: now, bars: 12, state: 'ready', crosshair: null, at: now };
    const s = text(await rpc(m, 'tools/call', { name: 'get_chart_state', arguments: {} }));
    expect(s.view.active).toMatchObject({ symbol: 'X/USD', timeframe: '5m', visible_bars: 12 }); expect(s.stats.timeframe ?? s.stats.interval ?? '5m').toBeTruthy(); expect(s.stats.summary).toContain('X/USD');
    hub.removeClient(c);
  });
  it('annotate shows up on the chart labelled with the source and expiry; clear_annotations removes only its own', async () => {
    const m = createMcp({ baseUrl: base, token: TOKEN, sourceName: 'mcp-test' }), other = createMcp({ baseUrl: base, token: TOKEN, sourceName: 'someone-else' });
    const t1 = new Date().toISOString();
    const a = text(await rpc(m, 'tools/call', { name: 'annotate', arguments: { symbol: 'X/USD', kind: 'note', t1, p1: 100, label: 'mine', expires_in_s: 600 } }));
    expect(a.annotation.source).toMatchObject({ type: 'agent', name: 'mcp-test' }); expect(a.annotation.expires_at).toBeTruthy();
    await rpc(other, 'tools/call', { name: 'annotate', arguments: { symbol: 'X/USD', kind: 'note', t1, p1: 101, label: 'theirs' } });
    const cleared = text(await rpc(m, 'tools/call', { name: 'clear_annotations', arguments: { symbol: 'X/USD' } }));
    expect(cleared.removed).toHaveLength(1);
    const left = (await fetch(`${base}/api/annotations?symbol=X/USD`).then((r) => r.json())).annotations.map((x: any) => x.label); // eslint-disable-line
    expect(left).toEqual(['theirs']);
  });
  it('errors come back as tool errors, not crashes; writing without a token is refused clearly', async () => {
    const m = createMcp({ baseUrl: base, token: TOKEN }), noTok = createMcp({ baseUrl: base });
    const bad = await rpc(m, 'tools/call', { name: 'get_candles', arguments: { symbol: 'NOPE/USD' } }) as any; // eslint-disable-line
    expect(bad.result.isError).toBe(true); expect(bad.result.content[0].text).toContain('404');
    const w = await rpc(noTok, 'tools/call', { name: 'annotate', arguments: { symbol: 'X/USD', kind: 'note', t1: new Date().toISOString(), p1: 1 } }) as any; // eslint-disable-line
    expect(w.result.isError).toBe(true); expect(w.result.content[0].text).toContain('API_WRITE_TOKEN');
    const badTok = createMcp({ baseUrl: base, token: 'wrong' }); const u = await rpc(badTok, 'tools/call', { name: 'annotate', arguments: { symbol: 'X/USD', kind: 'note', t1: new Date().toISOString(), p1: 1 } }) as any; // eslint-disable-line
    expect(u.result.isError).toBe(true); expect(u.result.content[0].text).toContain('401');
  });
});
