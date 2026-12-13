import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hub } from './hub';
import { createApp, type App } from './app';
import type { FeedAdapter, StatusEvent } from '../adapters/feed';
import type { Bar, Tick, Timeframe } from '../core/types';

/** A feed the test drives by hand, with its own clock. */
class StubFeed implements FeedAdapter {
  tickCbs = new Set<(t: Tick) => void>(); statusCbs = new Set<(s: StatusEvent) => void>(); histCalls = 0;
  connect() {} subscribe() {} unsubscribe() {} close() {}
  onTick(cb: (t: Tick) => void) { this.tickCbs.add(cb); return () => this.tickCbs.delete(cb); }
  onStatus(cb: (s: StatusEvent) => void) { this.statusCbs.add(cb); return () => this.statusCbs.delete(cb); }
  async history(_s: string, _tf: Timeframe): Promise<Bar[]> { this.histCalls++; return []; }
  tick(ts: number, price: number) { for (const cb of this.tickCbs) cb({ symbol: 'BTC/USD', ts, price, volume: 0 }); }
  status(status: StatusEvent['status'], at: number) { for (const cb of this.statusCbs) cb({ status, at }); }
}
const M = 60_000, T0 = Date.UTC(2026, 0, 5, 10, 0);
let feed: StubFeed, hub: Hub, clock: number;
beforeEach(() => { feed = new StubFeed(); clock = T0; hub = new Hub([{ id: 'td', kind: 'live', symbols: ['BTC/USD'], feed }], () => {}, () => clock); hub.start(); });
afterEach(() => hub.stop());
const types = () => { const out: Array<{ type: string; timeframe: string | null; data: Record<string, any>; summary: string }> = []; hub.events.subscribe((e) => out.push(e)); return out; }; // eslint-disable-line

describe('agent events', () => {
  it('bar_closed fires when the next bar starts, carries provenance, one per timeframe boundary', () => {
    const ev = types(); feed.tick(T0 + 5_000, 100); feed.tick(T0 + 30_000, 101); feed.tick(T0 + M + 1_000, 102);
    const closed = ev.filter((e) => e.type === 'bar_closed' && e.timeframe === '1m'); expect(closed).toHaveLength(1);
    expect(closed[0].data.bar).toMatchObject({ time: new Date(T0).toISOString(), open: 100, close: 101, provenance: { source: 'live', ticks: 2, confidence: 'normal' } });
    expect(closed[0].summary).toContain('closed');
  });
  it('gap_detected fires with the missing count when bars are skipped, and says it is a data problem for always-open markets', () => {
    const ev = types(); feed.tick(T0 + 5_000, 100); feed.tick(T0 + 4 * M + 1_000, 105);
    const g = ev.find((e) => e.type === 'gap_detected' && e.timeframe === '1m')!; expect(g.data).toMatchObject({ missing_bars: 3, kind: 'missing' }); expect(g.summary).toContain('data problem');
  });
  it('feed_disconnected then reconnected with the window; backfill starts (REST history is requested)', async () => {
    const ev = types(); feed.status('live', T0); feed.status('reconnecting', T0 + 1000); clock = T0 + 9000; feed.status('live', T0 + 9000);
    expect(ev.map((e) => e.type)).toEqual(expect.arrayContaining(['feed_disconnected', 'reconnected']));
    expect(ev.find((e) => e.type === 'reconnected')!.data).toMatchObject({ duration_ms: 8000, backfill: 'started', symbols: ['BTC/USD'] });
  });
  it('user_measured carries the measure numbers; viewport_changed is debounced and ignores crosshair-only moves', async () => {
    const ev = types(); const c = hub.addClient(() => {}); hub.subscribe(c, 'BTC/USD');
    hub.humanAnnotation('BTC/USD', { kind: 'measure', t1: T0, p1: 100, t2: T0 + 10 * M, p2: 103, label: '+3.00% over 10 bars', meta: { change_pct: 3, bars: 10, max_drawdown_pct: 0.4 } });
    expect(ev.find((e) => e.type === 'user_measured')!.data).toMatchObject({ change_pct: 3, bars: 10, max_drawdown_pct: 0.4, label: '+3.00% over 10 bars' });
    const view = (fromT: number, price: number) => { c.view = { symbol: 'BTC/USD', tf: '1m', fromT, toT: fromT + 60 * M, bars: 60, state: 'ready', crosshair: { t: fromT, price }, at: 0 }; hub.noteView(c); };
    view(T0, 1); view(T0 + 1000, 1); view(T0 + 2000, 1); await new Promise((r) => setTimeout(r, 600));
    expect(ev.filter((e) => e.type === 'viewport_changed')).toHaveLength(1);
    view(T0 + 2000, 99); await new Promise((r) => setTimeout(r, 600)); expect(ev.filter((e) => e.type === 'viewport_changed')).toHaveLength(1); // crosshair only
    view(T0 + 5 * M, 1); await new Promise((r) => setTimeout(r, 600)); expect(ev.filter((e) => e.type === 'viewport_changed')).toHaveLength(2);
  });
  it('annotations with expires_in_s remove themselves and every chart is told', () => {
    const msgs: any[] = []; const c = hub.addClient((m) => msgs.push(m)); hub.subscribe(c, 'BTC/USD'); // eslint-disable-line
    const a = hub.addAnnotation('BTC/USD', { kind: 'note', source: { type: 'agent', name: 'bot' }, label: 'watch', t1: T0, p1: 100, expiresAt: T0 + 5000 })!;
    clock = T0 + 4000; hub.sweepAnnotations(); expect(hub.engines.get('BTC/USD')!.annotations.size).toBe(1);
    clock = T0 + 6000; hub.sweepAnnotations(); expect(hub.engines.get('BTC/USD')!.annotations.size).toBe(0);
    expect(msgs.some((m) => m.type === 'annotation' && m.op === 'remove' && m.id === a.id)).toBe(true);
  });
});

describe('GET /api/agent/events (SSE over HTTP)', () => {
  let app: App, base: string;
  beforeEach(async () => { app = createApp({ hub, staticRoot: '/nonexistent' }); base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`; });
  afterEach(async () => { await app.close(); });
  const read = async (url: string, headers: Record<string, string> = {}, ms = 400): Promise<string> => {
    const ctl = new AbortController(), r = await fetch(url, { headers, signal: ctl.signal }); const dec = new TextDecoder(); let out = ''; const rd = r.body!.getReader();
    const t = setTimeout(() => ctl.abort(), ms); try { for (;;) { const { value, done } = await rd.read(); if (done) break; out += dec.decode(value); } } catch { /* aborted */ } clearTimeout(t); return out;
  };
  it('streams matching events with id/event/data, filters by type, and resumes with Last-Event-ID', async () => {
    feed.tick(T0 + 5_000, 100); feed.tick(T0 + M + 1_000, 101); // creates bar_closed events (ids 1..) before any client connects
    const live = read(`${base}/api/agent/events?types=user_measured`, {}, 500); await new Promise((r) => setTimeout(r, 150));
    hub.humanAnnotation('BTC/USD', { kind: 'measure', t1: T0, p1: 100, t2: T0 + M, p2: 101, label: 'm', meta: { bars: 2 } });
    const text = await live; expect(text).toContain('event: user_measured'); expect(text).not.toContain('event: bar_closed'); expect(text).toMatch(/id: \d+/);
    const replay = await read(`${base}/api/agent/events?types=bar_closed&timeframes=1m`, { 'last-event-id': '0' }); expect(replay).toContain('event: bar_closed'); expect(replay).toContain('"timeframe":"1m"'); expect(replay).not.toContain('"timeframe":"5m"');
  });
  it('validates filters', async () => {
    expect((await fetch(`${base}/api/agent/events?types=nope`)).status).toBe(400);
    expect((await fetch(`${base}/api/agent/events?timeframes=7m`)).status).toBe(400);
  });
});
