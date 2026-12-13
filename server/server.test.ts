import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { WebSocket } from 'ws';
import { Hub } from './hub';
import { createApp, type App } from './app';
import { MockFeed } from '../adapters/mock-feed';

let app: App, hub: Hub, base: string, port: number;
const TOKEN = 'test-token-123';
beforeAll(async () => {
  const feed = new MockFeed({ symbols: [{ symbol: 'SIM:BTC/USD', start: 90000 }, { symbol: 'SIM:EUR/USD', start: 1.08, vol: 0.1 }], tickMs: 100 });
  hub = new Hub([{ id: 'sim', kind: 'simulated', symbols: ['SIM:BTC/USD', 'SIM:EUR/USD'], feed }]);
  app = createApp({ hub, staticRoot: '/nonexistent', writeToken: TOKEN }); hub.start(); port = await app.listen(0, '127.0.0.1'); base = `http://127.0.0.1:${port}`;
});
afterAll(async () => { await app.close(); });
const get = (p: string) => fetch(base + p).then(async (r) => ({ status: r.status, body: await r.json() }));
const post = (p: string, body: unknown, token?: string) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

describe('http', () => {
  it('healthz + 404 error shape', async () => { expect((await get('/healthz')).body).toEqual({ ok: true }); const r = await get('/api/nope'); expect(r.status).toBe(404); expect(r.body.error.code).toBe('not_found'); });
  it('openapi + llms.txt', async () => { const o = await get('/openapi.json'); expect(o.body.openapi).toBe('3.1.0'); expect(Object.keys(o.body.paths)).toContain('/api/candles'); const t = await fetch(base + '/llms.txt').then((r) => r.text()); expect(t).toContain('/api/annotations'); });
  it('symbols, candles (ISO, oldest first), stats with summary and integrity', async () => {
    const s = await get('/api/symbols'); expect(s.body.symbols.map((x: { symbol: string }) => x.symbol)).toContain('SIM:BTC/USD');
    const c = await get('/api/candles?symbol=SIM:BTC/USD&timeframe=1m&limit=30'); expect(c.status).toBe(200); expect(c.body.count).toBe(30); expect(c.body.candles[0].time < c.body.candles[29].time).toBe(true); expect(c.body.candles[0].time).toMatch(/Z$/);
    const st = await get('/api/stats?symbol=SIM:BTC/USD&timeframe=5m&bars=20'); expect(st.status).toBe(200); expect(st.body.summary).toContain('SIM:BTC/USD'); expect(st.body.integrity.feed_state).toBeDefined(); expect(['up', 'down', 'flat']).toContain(st.body.trend);
    expect((await get('/api/integrity?symbol=SIM:BTC/USD')).body.missing_gap_count).toBe(0);
    expect(c.body.candles[0].provenance).toMatchObject({ source: expect.stringMatching(/history|live|backfill/), confidence: expect.stringMatching(/normal|reduced/), patched: expect.any(Boolean) });
    expect(st.body.provenance.note).toBeTruthy();
  });
  it('consistent validation errors', async () => {
    expect((await get('/api/candles')).body.error).toMatchObject({ code: 'missing_parameter', field: 'symbol' });
    expect((await get('/api/candles?symbol=NOPE')).status).toBe(404);
    expect((await get('/api/candles?symbol=SIM:BTC/USD&timeframe=7m')).body.error.field).toBe('timeframe');
    expect((await get('/api/candles?symbol=SIM:BTC/USD&limit=99999')).status).toBe(400);
    expect((await get('/api/candles?symbol=SIM:BTC/USD&from=garbage')).body.error.field).toBe('from');
  });
  it('writes need the bearer token and validate input', async () => {
    const ann = { symbol: 'SIM:BTC/USD', kind: 'zone', t1: '2026-01-05T10:00:00Z', p1: 90000, t2: '2026-01-05T11:00:00Z', p2: 91000, label: 'support', source: { name: 'bot' } };
    expect((await post('/api/annotations', ann)).status).toBe(401); expect((await post('/api/annotations', ann, 'wrong')).status).toBe(401);
    expect((await post('/api/annotations', { ...ann, source: {} }, TOKEN)).body.error.field).toBe('source.name');
    expect((await post('/api/annotations', { ...ann, kind: 'zone', t2: undefined }, TOKEN)).status).toBe(400);
    const ok = await post('/api/annotations', ann, TOKEN); expect(ok.status).toBe(201); expect(ok.body.annotation.source).toEqual({ type: 'agent', name: 'bot' });
    const list = await get('/api/annotations?symbol=SIM:BTC/USD'); expect(list.body.count).toBe(1);
    const del = await fetch(`${base}/api/annotations/${ok.body.annotation.id}?symbol=SIM:BTC/USD`, { method: 'DELETE', headers: { authorization: `Bearer ${TOKEN}` } }); expect(del.status).toBe(200);
  });
});

describe('websocket fan-out', () => {
  it('hello, subscribe, ticks, view report, live annotation from agent', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); const msgs: Array<Record<string, unknown>> = []; ws.on('message', (d) => msgs.push(JSON.parse(String(d))));
    await new Promise((r) => ws.on('open', r)); await new Promise((r) => setTimeout(r, 50));
    expect(msgs[0].type).toBe('hello'); ws.send(JSON.stringify({ type: 'sub', symbol: 'SIM:BTC/USD' }));
    ws.send(JSON.stringify({ type: 'view', symbol: 'SIM:BTC/USD', tf: '1m', fromT: Date.parse('2026-01-05T10:00:00Z'), toT: Date.parse('2026-01-05T11:00:00Z'), bars: 60, crosshair: { t: Date.parse('2026-01-05T10:30:00Z'), price: 90500 }, state: 'live' }));
    await new Promise((r) => setTimeout(r, 1500)); expect(msgs.some((m) => m.type === 'tick' && m.symbol === 'SIM:BTC/USD')).toBe(true); expect(msgs.some((m) => m.type === 'tick' && m.symbol === 'SIM:EUR/USD')).toBe(false);
    const v = await get('/api/view'); expect(v.body.active.symbol).toBe('SIM:BTC/USD'); expect(v.body.active.crosshair.price).toBe(90500);
    await post('/api/annotations', { symbol: 'SIM:BTC/USD', kind: 'note', t1: '2026-01-05T10:30:00Z', p1: 90500, label: 'hi', source: { name: 'agent-x' } }, TOKEN); await new Promise((r) => setTimeout(r, 100));
    expect(msgs.some((m) => m.type === 'annotation' && (m.a as { source: { type: string } }).source.type === 'agent')).toBe(true);
    ws.close(); await new Promise((r) => setTimeout(r, 50)); expect(hub.clients.size).toBe(0);
  });
});
