import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { Hub, type ClientConn } from './hub';
import { handleApi } from './api';
import type { Explainer } from './explain';
import { TIMEFRAMES, type Timeframe } from '../core/types';

export interface AppOptions { hub: Hub; staticRoot: string; writeToken?: string; debugFaults?: boolean; /** Extra origins (e.g. https://partner.example) allowed to open the WebSocket besides the page's own host. */ allowedOrigins?: string[]; trustProxyHops?: number; explainer?: Explainer; /** Booleans and counts only, never values. Shown on /healthz so a misconfigured deploy is obvious. */ health?: () => Record<string, unknown>; now?: () => number; log?: (m: string) => void }
export interface App { server: Server; wss: WebSocketServer; listen(port: number, host: string): Promise<number>; close(): Promise<void> }

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
};
const SEC = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);

export function createApp(o: AppOptions): App {
  const now = o.now ?? Date.now, log = o.log ?? (() => {}), root = resolve(o.staticRoot);
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname === '/healthz') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ ok: true, ...(o.health?.() ?? {}) })); return; }
      if (await handleApi(req, res, url, { hub: o.hub, writeToken: o.writeToken, now, debugFaults: o.debugFaults, trustProxyHops: o.trustProxyHops, explainer: o.explainer })) return;
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { allow: 'GET, HEAD' }).end(); return; }
      let rel: string; try { rel = normalize(decodeURIComponent(url.pathname === '/demo' ? '/' : url.pathname)); } catch { res.writeHead(400).end(); return; }
      if (rel.endsWith('/') || rel === '.' || rel === '') rel = join(rel, 'index.html');
      const file = join(root, rel.replace(/^([/\\])+/, ''));
      if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
      try {
        const body = await readFile(file);
        const hashed = /\/assets\//.test(file);
        // ?debug pages opt in to cross-origin isolation so performance.measureUserAgentSpecificMemory() works (exact, GC-backed heap numbers for the Prove it panel). Nothing else is isolated.
        const iso = file.endsWith('index.html') && url.searchParams.has('debug') ? { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' } : {};
        res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache', ...SEC, ...iso });
        res.end(req.method === 'HEAD' ? undefined : body);
      } catch {
        res.writeHead(404, { 'content-type': 'application/json', ...SEC }); res.end('{"error":{"code":"not_found","message":"Not found"}}');
      }
    } catch (e) { log(`http error: ${(e as Error).message}`); if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"error":{"code":"internal","message":"Internal error"}}'); }
  });

  const wss = new WebSocketServer({
    server, path: '/ws', maxPayload: 16 * 1024,
    // Cross-site pages must not be able to drive a visitor's socket. Browsers always send Origin; non-browser tools may omit it, which this cannot (and does not claim to) stop.
    verifyClient: ({ origin, req }: { origin: string; req: { headers: { host?: string } } }) => { if (!origin) return true; if ((o.allowedOrigins ?? []).includes(origin)) return true; try { return new URL(origin).host === req.headers.host; } catch { return false; } },
  });
  const alive = new WeakSet<WebSocket>();
  const ping = setInterval(() => { for (const ws of wss.clients) { if (!alive.has(ws)) { ws.terminate(); continue; } alive.delete(ws); ws.ping(); } }, 25_000);
  wss.on('connection', (ws) => {
    alive.add(ws); ws.on('pong', () => alive.add(ws));
    if (wss.clients.size > 300) { ws.close(1013, 'busy'); return; }
    const conn: ClientConn = o.hub.addClient((m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); });
    let count = 0, windowStart = now();
    ws.on('message', (raw) => {
      if (now() - windowStart > 1000) { windowStart = now(); count = 0; }
      if (++count > 60) { if (count > 300) ws.close(1008, 'rate'); return; }
      let m: Record<string, unknown>; try { m = JSON.parse(String(raw)); } catch { return; }
      const symbol = typeof m.symbol === 'string' ? m.symbol : '';
      switch (m.type) {
        case 'sub': if (!o.hub.subscribe(conn, symbol)) conn.send({ type: 'error', code: 'unknown_symbol', symbol }); break;
        case 'unsub': conn.subs.delete(symbol); break;
        case 'annotate': if (o.hub.engines.has(symbol) && !o.hub.humanAnnotation(symbol, m.annotation)) conn.send({ type: 'error', code: 'invalid_annotation' }); break;
        case 'remove_annotation': if (typeof m.id === 'string') o.hub.removeHumanAnnotation(symbol, m.id); break;
        case 'view': {
          const tf = m.tf as Timeframe, c = m.crosshair as { t?: unknown; price?: unknown } | null | undefined;
          if (!o.hub.engines.has(symbol) || !TIMEFRAMES.includes(tf) || !Number.isFinite(num(m.fromT)) || !Number.isFinite(num(m.toT))) break;
          conn.view = { symbol, tf, fromT: num(m.fromT), toT: num(m.toT), bars: Math.max(0, num(m.bars) || 0), state: String(m.state ?? '').slice(0, 20), crosshair: c && Number.isFinite(num(c.t)) && Number.isFinite(num(c.price)) ? { t: num(c.t), price: num(c.price) } : null, at: now() };
          if (conn.view) o.hub.noteView(conn);
          break;
        }
      }
    });
    ws.on('close', () => o.hub.removeClient(conn));
    ws.on('error', () => o.hub.removeClient(conn));
  });

  return {
    server, wss,
    listen: (port, host) => new Promise((ok) => server.listen(port, host, () => ok((server.address() as { port: number }).port))),
    close: () => new Promise((ok) => { clearInterval(ping); for (const ws of wss.clients) ws.terminate(); wss.close(); o.hub.stop(); server.closeAllConnections?.(); server.close(() => ok()); }),
  };
}
