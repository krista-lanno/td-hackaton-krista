import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Hub } from './hub';
import { openapi, llmsTxt } from './docs';
import { apiCandle } from './shape';
import { EVENT_TYPES, type AgentEvent } from './events';
import { TF_MS, TIMEFRAMES, type Timeframe } from '../core/types';
import { rangeStats } from '../core/stats';
import { isoTime, formatDuration, formatPct } from '../core/format';
import { validateAnnotation, type Annotation } from '../core/annotations';
import type { Engine } from '../core/engine';
import type { SeriesStore } from '../core/series';
import type { Provenance } from '../core/types';
import { staleMsFor } from '../core/integrity';
import { buildSnapshot } from './snapshot';
import { createExplainer, type Explainer } from './explain';

export interface ApiCtx { hub: Hub; writeToken?: string; now: () => number; debugFaults?: boolean; /** Reverse proxies in front of this server (Railway = 1). X-Forwarded-For is only believed from the right, never the client-controlled left. */ trustProxyHops?: number; /** Gemini explainer. Defaults to one without a key, which answers with the template summary. */ explainer?: Explainer }
const noKeyExplainer = createExplainer();

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS', 'access-control-max-age': '600' };
const send = (res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS, ...extra });
  res.end(JSON.stringify(body));
};
export const fail = (res: ServerResponse, status: number, code: string, message: string, field?: string, extra?: Record<string, string>) =>
  send(res, status, { error: { code, message, ...(field ? { field } : {}) } }, extra);

const hits = new Map<string, { n: number; reset: number }>();
function limited(ip: string, write: boolean, now: number): number {
  const key = `${ip}|${write ? 'w' : 'r'}`; let h = hits.get(key);
  if (!h || now > h.reset) { h = { n: 0, reset: now + 60_000 }; hits.set(key, h); if (hits.size > 5000) for (const [k, v] of hits) if (now > v.reset) hits.delete(k); }
  return ++h.n > (write ? 30 : 240) ? Math.ceil((h.reset - now) / 1000) : 0;
}
/** The address a trusted proxy appended is the LAST hop it saw; everything left of it is whatever the client claimed. */
function clientIp(req: IncomingMessage, hops: number): string {
  const xff = String(req.headers['x-forwarded-for'] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (hops > 0 && xff.length >= hops) return xff[xff.length - hops];
  return req.socket.remoteAddress ?? '';
}
const digest = (s: string) => createHash('sha256').update(s).digest();
const authorized = (req: IncomingMessage, token: string): boolean => { const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? ''); return !!m && timingSafeEqual(digest(m[1]), digest(token)); };

async function readBody(req: IncomingMessage, max = 8192): Promise<unknown> {
  let size = 0; const parts: Buffer[] = [];
  for await (const c of req) { size += (c as Buffer).length; if (size > max) throw Object.assign(new Error('Body too large'), { code: 'payload_too_large' }); parts.push(c as Buffer); }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw Object.assign(new Error('Body must be valid JSON'), { code: 'invalid_json' }); }
}

export function baseUrlOf(req: IncomingMessage): string {
  const host = String(req.headers.host ?? ''); const proto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
  return /^[a-z0-9.\-:]+$/i.test(host) ? `${proto}://${host}` : '';
}
const apiAnn = (a: Annotation) => ({ id: a.id, kind: a.kind, source: a.source, label: a.label, t1: isoTime(a.t1), p1: a.p1, ...(a.t2 !== undefined ? { t2: isoTime(a.t2), p2: a.p2 } : {}), created_at: isoTime(a.createdAt), ...(a.expiresAt !== undefined ? { expires_at: isoTime(a.expiresAt) } : {}), ...(a.meta ? { meta: a.meta } : {}) });
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
function provSummary(s: SeriesStore, i0: number, i1: number) {
  let live = 0, history = 0, backfill = 0, patched = 0, reduced = 0;
  for (let i = i0; i <= i1; i++) { const p = s.provenance(i); if (p.source === 'live') live++; else if (p.source === 'backfill') backfill++; else history++; if (p.patched) patched++; if (p.confidence === 'reduced') reduced++; }
  return { live_bars: live, history_bars: history, backfill_bars: backfill, patched_bars: patched, reduced_confidence_bars: reduced, note: reduced ? `${reduced} bar(s) in this window were patched, backfilled or had late ticks: treat their values with lower confidence.` : 'All bars in this window are normal confidence.' };
}

function integritySummary(e: Engine, tf: Timeframe, i0: number, i1: number, now: number) {
  const c = e.integrity.counters, st = e.integrity.state(now, staleMsFor(e.symbol), e.gapPolicy.sessions), last = e.integrity.lastTickAt;
  const gaps = e.gaps(tf, i0, i1);
  const missing = gaps.filter((g) => g.kind === 'missing');
  return {
    feed_state: st, last_tick_age_seconds: last === null ? null : Math.round((now - last) / 100) / 10,
    duplicates_dropped: c.duplicates, out_of_order: c.outOfOrder, late_patches: c.patches, late_inserts: c.inserts, reconnects: c.reconnects, backfills: c.backfills,
    gaps: gaps.slice(-20).map((g) => ({ from: isoTime(g.fromT), to: isoTime(g.toT - e.stores[tf].tfMs), missing_bars: g.missingBars, kind: g.kind })),
    missing_gap_count: missing.length, closure_gap_count: gaps.length - missing.length,
    reconnect_windows: e.integrity.windows.slice(-5).map((w) => ({ start: isoTime(w.start), end: w.end === null ? null : isoTime(w.end), reason: w.reason ?? null })),
  };
}
const integrityText = (i: ReturnType<typeof integritySummary>) =>
  `Feed ${i.feed_state}${i.last_tick_age_seconds !== null ? ` (last tick ${i.last_tick_age_seconds}s ago)` : ''}; ${i.missing_gap_count} missing gap(s), ${i.closure_gap_count} market closure(s), ${i.duplicates_dropped} duplicate(s) dropped, ${i.out_of_order} out-of-order, ${i.late_patches} late patch(es), ${i.reconnects} reconnect(s).`;

const FAULT_LIMIT = new Map<string, { n: number; reset: number }>();
const faultLimited = (ip: string, now: number): boolean => { let h = FAULT_LIMIT.get(ip); if (!h || now > h.reset) { h = { n: 0, reset: now + 60_000 }; FAULT_LIMIT.set(ip, h); if (FAULT_LIMIT.size > 1000) for (const [k, v] of FAULT_LIMIT) if (now > v.reset) FAULT_LIMIT.delete(k); } return ++h.n > 12; };
const FAULTS = ['drop', 'duplicate', 'out_of_order', 'late_patch', 'skip', 'burst'] as const;

export async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL, ctx: ApiCtx): Promise<boolean> {
  const path = url.pathname;
  const isApi = path.startsWith('/api/') || path === '/openapi.json' || path === '/llms.txt';
  if (!isApi) return false;
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return true; }
  const now = ctx.now(), write = req.method !== 'GET' && req.method !== 'HEAD';
  const ip = clientIp(req, ctx.trustProxyHops ?? 1);
  const wait = limited(ip, write, now);
  if (wait) { fail(res, 429, 'rate_limited', `Too many requests, retry in ${wait}s`, undefined, { 'retry-after': String(wait) }); return true; }
  const { hub } = ctx, q = url.searchParams, base = baseUrlOf(req);

  if (req.method === 'GET' && path === '/openapi.json') { send(res, 200, openapi(base), { 'cache-control': 'public, max-age=300' }); return true; }
  if (req.method === 'GET' && path === '/llms.txt') { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300', ...CORS }); res.end(llmsTxt(base)); return true; }

  // Server-Sent Events: what is happening to the chart and the user, as it happens. Reads are open like the rest of the read API.
  if (req.method === 'GET' && path === '/api/agent/events') {
    const list = (name: string): string[] | null => { const raw = q.get(name); return raw ? raw.split(',').map((x) => x.trim()).filter(Boolean) : null; };
    const types = list('types'), symbols = list('symbols'), tfs = list('timeframes');
    const badType = types?.find((t) => !(EVENT_TYPES as string[]).includes(t)); if (badType) { fail(res, 400, 'invalid_parameter', `types must be a comma list of ${EVENT_TYPES.join(', ')}`, 'types'); return true; }
    const badTf = tfs?.find((t) => !(TIMEFRAMES as string[]).includes(t)); if (badTf) { fail(res, 400, 'invalid_parameter', `timeframes must be a comma list of ${TIMEFRAMES.join(', ')}`, 'timeframes'); return true; }
    if (hub.events.subscribers >= 50) { fail(res, 503, 'too_many_streams', 'Too many open event streams; retry shortly'); return true; }
    const match = (e: AgentEvent): boolean => {
      if (types && !types.includes(e.type)) return false;
      if (tfs && e.timeframe && !tfs.includes(e.timeframe)) return false;
      if (symbols) { if (e.symbol) return symbols.includes(e.symbol); const ss = e.data.symbols as string[] | undefined; return !!ss?.some((x) => symbols.includes(x)); }
      return true;
    };
    const write = (e: AgentEvent) => { res.write(`id: ${e.id}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`); };
    res.writeHead(200, { ...CORS, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write(`retry: 3000\n: connected, last event id ${hub.events.lastId}\n\n`);
    const last = Number(req.headers['last-event-id'] ?? q.get('since') ?? NaN);
    if (Number.isFinite(last)) for (const e of hub.events.since(last)) if (match(e)) write(e);
    const off = hub.events.subscribe((e) => { if (match(e)) write(e); });
    const hb = setInterval(() => res.write(': heartbeat\n\n'), 15_000); hb.unref?.();
    const done = () => { off(); clearInterval(hb); };
    req.on('close', done); res.on('error', done);
    return true;
  }

  // Fault injection on the real stream. The faults are applied between the upstream feed and the hub, so the server engine, the agent API,
  // the SSE events and every connected browser all see exactly the same problem. Bounded, rate limited, and switchable off (DEBUG_FAULTS=0).
  if (req.method === 'POST' && path === '/api/debug/fault') {
    if (!ctx.debugFaults) { fail(res, 404, 'not_found', 'Fault injection is disabled on this server'); return true; }
    if (faultLimited(ip, now)) { fail(res, 429, 'rate_limited', 'Fault injection is limited to 12 per minute per client', undefined, { 'retry-after': '30' }); return true; }
    let body: Record<string, unknown>; try { body = (await readBody(req)) as Record<string, unknown>; } catch (e) { fail(res, 400, (e as { code?: string }).code ?? 'invalid_json', (e as Error).message); return true; }
    const action = String(body?.action), symbol = String(body?.symbol ?? '');
    if (!(FAULTS as readonly string[]).includes(action)) { fail(res, 400, 'invalid_parameter', `action must be one of ${FAULTS.join(', ')}`, 'action'); return true; }
    const g = hub.groupOf.get(symbol); if (!g?.faults) { fail(res, 404, 'unknown_symbol', `Unknown symbol "${symbol.slice(0, 40)}"`, 'symbol'); return true; }
    const f = g.faults, tfMs = TF_MS[(TIMEFRAMES.includes(body.timeframe as Timeframe) ? body.timeframe : '1m') as Timeframe], last = hub.lastTick.get(symbol);
    const ms = Math.min(Math.max(Number(body.ms) || 0, 0), 180_000); let detail = '';
    if ((action === 'drop' || action === 'skip') && now < hub.faultBusyUntil) { const left = Math.ceil((hub.faultBusyUntil - now) / 1000); fail(res, 429, 'fault_in_progress', `A ${hub.faultBusyWhat} is already running on the shared stream (about ${left} s left). One at a time, so nobody's demo is frozen twice.`, undefined, { 'retry-after': String(left) }); return true; }
    if (action === 'drop' || action === 'skip') {
      hub.faultStarts = hub.faultStarts.filter((t) => now - t < 600_000);
      if (hub.faultStarts.length >= hub.faultBudget) { const left = Math.ceil((600_000 - (now - hub.faultStarts[0])) / 1000); fail(res, 429, 'fault_budget', `Drops and skips are limited to ${hub.faultBudget} per 10 minutes for everyone together (each one costs vendor REST credits to backfill). Try again in about ${left} s.`, undefined, { 'retry-after': String(left) }); return true; }
      hub.faultStarts.push(now);
    }
    switch (action) {
      case 'drop': { const d = Math.min(Math.max(ms || 4000, 1000), 15_000); f.dropConnection(d); hub.faultBusyUntil = now + Math.max(d, hub.faultMinGapMs); hub.faultBusyWhat = 'connection drop'; detail = `connection dropped for ${d} ms, REST backfill follows on reconnect`; break; }
      case 'duplicate': f.duplicateBurst(12); detail = 'last 12 ticks re-delivered'; break;
      case 'out_of_order': f.outOfOrderBurst(6); detail = 'next 6 ticks will arrive reversed'; break;
      case 'late_patch': { if (!last) { fail(res, 409, 'no_data', 'No tick seen yet for this symbol'); return true; } f.latePatch(symbol, +(last.price * 1.0006).toPrecision(8), 3 * 60_000); detail = 'a tick stamped 3 minutes ago was delivered'; break; }
      case 'skip': { const d = Math.min(Math.max(ms || tfMs * 2 + 5000, 1000), 180_000); f.skipInterval(d); hub.faultBusyUntil = now + Math.max(d, hub.faultMinGapMs); hub.faultBusyWhat = 'skipped interval'; detail = `delivery silently stopped for ${d} ms (no reconnect, no backfill)`; break; }
      case 'burst': f.burst(50, 3); detail = 'message rate x50 for 3 s'; break;
    }
    ctx.hub.noteFault?.(symbol, action, detail);
    send(res, 200, { ok: true, action, symbol, scope: 'server: all viewers and agents see it', detail }); return true;
  }

  const symbolOf = (): Engine | null => {
    const s = q.get('symbol');
    if (!s) { fail(res, 400, 'missing_parameter', 'symbol is required', 'symbol'); return null; }
    const e = hub.engines.get(s);
    if (!e) { fail(res, 404, 'unknown_symbol', `Unknown symbol "${s.slice(0, 40)}". Available: ${[...hub.engines.keys()].join(', ')}`, 'symbol'); return null; }
    return e;
  };
  const tfOf = (): Timeframe | null => {
    const t = (q.get('timeframe') ?? q.get('tf') ?? '1m') as Timeframe;
    if (!TIMEFRAMES.includes(t)) { fail(res, 400, 'invalid_parameter', `timeframe must be one of ${TIMEFRAMES.join(', ')}`, 'timeframe'); return null; }
    return t;
  };
  const intParam = (name: string, def: number, min: number, max: number): number | null => {
    const raw = q.get(name); if (raw === null) return def;
    const n = Number(raw); if (!Number.isInteger(n) || n < min || n > max) { fail(res, 400, 'invalid_parameter', `${name} must be an integer between ${min} and ${max}`, name); return null; }
    return n;
  };
  const timeParam = (name: string): number | undefined | null => {
    const raw = q.get(name); if (raw === null) return undefined;
    const t = /^\d{10,13}$/.test(raw) ? Number(raw) * (raw.length <= 10 ? 1000 : 1) : Date.parse(raw);
    if (!Number.isFinite(t)) { fail(res, 400, 'invalid_parameter', `${name} must be an ISO 8601 timestamp`, name); return null; }
    return t;
  };
  const load = async (e: Engine, tf: Timeframe): Promise<boolean> => {
    try { await hub.ensureHistory(e.symbol, tf); return true; }
    catch { fail(res, 503, 'upstream_unavailable', 'History is temporarily unavailable (upstream limit or outage); retry shortly'); return false; }
  };

  if (req.method === 'GET' && path === '/api/symbols') {
    const list = hub.symbolList().map(({ symbol, kind, feed }) => {
      const lt = hub.lastTick.get(symbol), e = hub.engines.get(symbol)!;
      return { symbol, kind, feed_status: e.integrity.state(now, staleMsFor(symbol), e.gapPolicy.sessions), last_price: lt?.price ?? null, last_tick_time: lt ? isoTime(lt.ts) : null };
    });
    send(res, 200, { symbols: list, timeframes: TIMEFRAMES, summary: `${list.length} symbols (${list.filter((s) => s.kind === 'live').length} live, ${list.filter((s) => s.kind === 'simulated').length} simulated).` });
    return true;
  }

  if (req.method === 'GET' && (path === '/api/candles' || path === '/api/history')) {
    const e = symbolOf(); if (!e) return true; const tf = tfOf(); if (!tf) return true;
    const limit = intParam('limit', path === '/api/history' ? 500 : 100, 1, 1000); if (limit === null) return true;
    const from = timeParam('from'); if (from === null) return true; const to = timeParam('to'); if (to === null) return true;
    if (!(await load(e, tf))) return true;
    const s = e.stores[tf];
    let i0 = from !== undefined ? s.lowerBound(from) : 0, i1 = to !== undefined ? s.indexAtOrBefore(to) : s.length - 1;
    if (from === undefined || i1 - i0 + 1 > limit) i0 = Math.max(i0, i1 - limit + 1);
    const n = Math.max(0, i1 - i0 + 1);
    if (path === '/api/history') {
      const bars: number[][] = []; for (let i = i0; i <= i1; i++) bars.push([s.time(i), s.open(i), s.high(i), s.low(i), s.close(i), s.volume(i)]);
      send(res, 200, { symbol: e.symbol, tf, bars }); return true;
    }
    const candles = []; for (let i = i0; i <= i1; i++) candles.push(apiCandle(s, i));
    const st = n ? rangeStats(s, i0, i1) : null;
    send(res, 200, {
      symbol: e.symbol, timeframe: tf, units: { price: 'quote currency', time: 'ISO 8601 UTC, bucket start', volume: 'as reported by source, 0 if none' }, count: n, candles,
      summary: st ? `${n} ${tf} candles for ${e.symbol}, ${isoTime(st.fromT)} to ${isoTime(st.toT)}; close ${st.close}, ${formatPct(st.changePct)} over the window. Last candle may still be forming.` : `No ${tf} candles for ${e.symbol} in that range.`,
    });
    return true;
  }

  if (req.method === 'GET' && path === '/api/stats') {
    const e = symbolOf(); if (!e) return true; const tf = tfOf(); if (!tf) return true;
    const bars = intParam('bars', 60, 2, 1000); if (bars === null) return true;
    if (!(await load(e, tf))) return true;
    const s = e.stores[tf], i1 = s.length - 1, i0 = Math.max(0, i1 - bars + 1), st = rangeStats(s, i0, i1);
    if (!st) { fail(res, 404, 'no_data', `No ${tf} data for ${e.symbol} yet`); return true; }
    const integ = integritySummary(e, tf, i0, i1, now), lt = hub.lastTick.get(e.symbol);
    send(res, 200, {
      symbol: e.symbol, timeframe: tf, window: { bars: st.bars, from: isoTime(st.fromT), to: isoTime(st.toT) },
      price: { open: st.open, close: st.close, change: r4(st.change), change_pct: r4(st.changePct), high: st.high, low: st.low, range_pct: r4(st.rangePct) },
      volatility_pct_per_bar: r4(st.volatilityPct), trend: st.trend, fitted_change_pct: r4(st.fittedChangePct),
      last_tick: lt ? { price: lt.price, time: isoTime(lt.ts) } : null, integrity: integ, provenance: provSummary(s, i0, i1),
      summary: `${e.symbol} ${tf}: ${formatPct(st.changePct)} over the last ${st.bars} bars (${formatDuration(st.toT - st.fromT + s.tfMs)}), range ${st.low} to ${st.high}, trend ${st.trend}, volatility ${r4(st.volatilityPct)}% per bar. ${integrityText(integ)}`,
    });
    return true;
  }

  if (req.method === 'GET' && path === '/api/agent/chart') {
    const e = symbolOf(); if (!e) return true; const tf = tfOf(); if (!tf) return true;
    if (!(await load(e, tf))) return true;
    const snap = buildSnapshot(e.stores[tf], e.symbol, tf, now);
    if (!snap) { fail(res, 404, 'no_data', `No ${tf} data for ${e.symbol} yet`); return true; }
    send(res, 200, snap); return true;
  }

  // Plain-language explanation of that snapshot. Gemini runs on the server only; any failure ends in the template summary, never an error.
  if (req.method === 'POST' && path === '/api/explain') {
    let body: Record<string, unknown> | null;
    try { body = (await readBody(req)) as Record<string, unknown> | null; } catch (err) { const c = (err as { code?: string }).code; fail(res, c === 'payload_too_large' ? 413 : 400, c ?? 'invalid_json', (err as Error).message); return true; }
    const symbol = typeof body?.symbol === 'string' ? body.symbol : '', tf = (body?.interval ?? body?.timeframe) as Timeframe;
    const e = hub.engines.get(symbol);
    if (!e) { fail(res, 404, 'unknown_symbol', `Unknown symbol. Available: ${[...hub.engines.keys()].join(', ')}`, 'symbol'); return true; }
    if (!TIMEFRAMES.includes(tf)) { fail(res, 400, 'invalid_parameter', `interval must be one of ${TIMEFRAMES.join(', ')}`, 'interval'); return true; }
    if (!(await load(e, tf))) return true;
    const r = await (ctx.explainer ?? noKeyExplainer).explain(`${symbol}|${tf}`, () => buildSnapshot(e.stores[tf], symbol, tf, now));
    if (!r) { fail(res, 404, 'no_data', `No ${tf} data for ${symbol} yet`); return true; }
    send(res, 200, r); return true;
  }

  if (req.method === 'GET' && path === '/api/integrity') {
    const e = symbolOf(); if (!e) return true; const tf = tfOf(); if (!tf) return true;
    if (!(await load(e, tf))) return true;
    const integ = integritySummary(e, tf, 0, e.stores[tf].length, now);
    send(res, 200, { symbol: e.symbol, timeframe: tf, ...integ, summary: integrityText(integ) }); return true;
  }

  if (req.method === 'GET' && path === '/api/view') {
    const views = [...hub.clients].filter((c) => c.view).map((c) => c.view!).sort((a, b) => b.at - a.at).map((v) => ({
      symbol: v.symbol, timeframe: v.tf, visible_from: isoTime(v.fromT), visible_to: isoTime(v.toT), visible_bars: v.bars,
      crosshair: v.crosshair ? { time: isoTime(v.crosshair.t), price: v.crosshair.price } : null, chart_state: v.state, age_seconds: Math.round((now - v.at) / 100) / 10,
    }));
    const a = views[0];
    send(res, 200, { views, active: a ?? null, summary: a ? `Human is viewing ${a.symbol} ${a.timeframe}, ${a.visible_from} to ${a.visible_to} (${a.visible_bars} bars)${a.crosshair ? `, crosshair at ${a.crosshair.time} price ${a.crosshair.price}` : ''}.` : 'No browser is connected right now.' });
    return true;
  }

  if (path === '/api/annotations' || path.startsWith('/api/annotations/')) {
    if (req.method === 'GET' && path === '/api/annotations') {
      const e = symbolOf(); if (!e) return true; const list = e.annotations.list();
      send(res, 200, { symbol: e.symbol, count: list.length, annotations: list.map(apiAnn) }); return true;
    }
    if (write) {
      if (!ctx.writeToken) { fail(res, 503, 'writes_disabled', 'Writes are disabled: no API_WRITE_TOKEN configured on the server'); return true; }
      if (!authorized(req, ctx.writeToken)) { fail(res, 401, 'unauthorized', 'Missing or invalid bearer token', undefined, { 'www-authenticate': 'Bearer' }); return true; }
      if (req.method === 'POST' && path === '/api/annotations') {
        let body: unknown;
        try { body = await readBody(req); } catch (err) { const c = (err as { code?: string }).code; fail(res, c === 'payload_too_large' ? 413 : 400, c ?? 'invalid_json', (err as Error).message); return true; }
        const b = body as Record<string, unknown> | null;
        const sym = typeof b?.symbol === 'string' ? b.symbol : '';
        if (!hub.engines.has(sym)) { fail(res, 404, 'unknown_symbol', `Unknown symbol. Available: ${[...hub.engines.keys()].join(', ')}`, 'symbol'); return true; }
        const name = typeof (b?.source as { name?: unknown } | undefined)?.name === 'string' ? ((b!.source as { name: string }).name).trim().slice(0, 40) : '';
        if (!name) { fail(res, 400, 'invalid_annotation', 'source.name is required for agent annotations', 'source.name'); return true; }
        const v = validateAnnotation(b, { type: 'agent', name }, now);
        if (!v.ok) { fail(res, 400, v.error.code, v.error.message, v.error.field); return true; }
        const a = hub.addAnnotation(sym, v.value)!;
        send(res, 201, { annotation: apiAnn(a), summary: `Added ${a.kind} "${a.label}" on ${sym} as agent ${name}; it is visible on the human's chart now.` }); return true;
      }
      if (req.method === 'DELETE' && path.startsWith('/api/annotations/')) {
        const e = symbolOf(); if (!e) return true;
        const id = decodeURIComponent(path.slice('/api/annotations/'.length));
        if (!hub.removeAnnotation(e.symbol, id)) { fail(res, 404, 'not_found', 'No such annotation'); return true; }
        send(res, 200, { removed: id }); return true;
      }
    }
  }

  fail(res, 404, 'not_found', `No such endpoint: ${req.method} ${path.slice(0, 80)}. See /openapi.json`);
  return true;
}
