/**
 * A thin MCP server (stdio, JSON-RPC 2.0, newline-delimited) over the chart's REST API. No SDK dependency: the protocol surface used here is
 * initialize, tools/list, tools/call and ping. It holds no state and no credentials of its own: it calls the same public endpoints an agent
 * could call with curl, and uses API_WRITE_TOKEN only for annotate / clear_annotations.
 */
export interface McpOptions { baseUrl: string; token?: string; fetch?: typeof fetch; sourceName?: string }
type Json = Record<string, unknown>;
interface Rpc { jsonrpc?: string; id?: string | number | null; method?: string; params?: Json }
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const TFS = ['1m', '5m', '15m', '1h', '1d'];

const TOOLS = [
  { name: 'get_chart_state', description: 'What the human is looking at right now (symbol, timeframe, visible range, crosshair) plus a plain-language summary and feed integrity for that view. Start here.',
    inputSchema: { type: 'object', properties: { symbol: { type: 'string', description: 'Override the symbol; defaults to what the human is viewing.' }, timeframe: { type: 'string', enum: TFS }, bars: { type: 'integer', minimum: 2, maximum: 1000, description: 'Bars for the stats window, default 60.' } } } },
  { name: 'get_candles', description: 'OHLCV candles, oldest first. Every candle has provenance (source history|live|backfill, tick count, late/duplicate counts, patched flag, confidence). Treat confidence "reduced" bars with lower confidence.',
    inputSchema: { type: 'object', required: ['symbol'], properties: { symbol: { type: 'string' }, timeframe: { type: 'string', enum: TFS }, limit: { type: 'integer', minimum: 1, maximum: 1000 }, from: { type: 'string', description: 'ISO 8601' }, to: { type: 'string', description: 'ISO 8601' } } } },
  { name: 'annotate', description: 'Draw on the human\'s chart (live, labelled with your source name). kind: note (needs t1,p1), line or zone (also need t2,p2). Times are ISO 8601 UTC. Optional expires_in_s makes it remove itself.',
    inputSchema: { type: 'object', required: ['symbol', 'kind', 't1', 'p1'], properties: { symbol: { type: 'string' }, kind: { type: 'string', enum: ['note', 'line', 'zone'] }, t1: { type: 'string' }, p1: { type: 'number' }, t2: { type: 'string' }, p2: { type: 'number' }, label: { type: 'string', maxLength: 80 }, expires_in_s: { type: 'integer', minimum: 1, maximum: 604800 } } } },
  { name: 'clear_annotations', description: 'Remove annotations from a symbol. By default only the ones this server created (source name match); pass all=true to remove every agent annotation, never the human\'s.',
    inputSchema: { type: 'object', required: ['symbol'], properties: { symbol: { type: 'string' }, id: { type: 'string', description: 'Remove just this annotation id.' }, all: { type: 'boolean' } } } },
] as const;

export function createMcp(o: McpOptions) {
  const f = o.fetch ?? fetch, base = o.baseUrl.replace(/\/+$/, ''), source = (o.sourceName ?? 'mcp-agent').slice(0, 40);
  const call = async (method: string, path: string, body?: unknown, auth = false): Promise<{ ok: boolean; status: number; json: Json }> => {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (auth) { if (!o.token) throw new Error('API_WRITE_TOKEN is not set for this MCP server, so it cannot write annotations'); headers.authorization = `Bearer ${o.token}`; }
    const r = await f(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = (await r.json().catch(() => ({}))) as Json; return { ok: r.ok, status: r.status, json };
  };
  const qs = (p: Record<string, unknown>) => { const u = new URLSearchParams(); for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== null && v !== '') u.set(k, String(v)); const s = u.toString(); return s ? `?${s}` : ''; };
  const fail = (r: { status: number; json: Json }): never => { const e = r.json.error as { message?: string } | undefined; throw new Error(`${r.status}: ${e?.message ?? 'request failed'}`); };

  const tools: Record<string, (a: Json) => Promise<unknown>> = {
    async get_chart_state(a) {
      const view = await call('GET', '/api/view'); if (!view.ok) fail(view);
      const v = view.json.active as Json | null, symbol = (a.symbol as string | undefined) ?? (v?.symbol as string | undefined), timeframe = (a.timeframe as string | undefined) ?? (v?.timeframe as string | undefined) ?? '1m';
      if (!symbol) return { view: view.json, note: 'No human is connected, so there is no view. Pass symbol to get stats anyway.' };
      const stats = await call('GET', '/api/stats' + qs({ symbol, timeframe, bars: a.bars })); if (!stats.ok) fail(stats);
      return { view: view.json, stats: stats.json };
    },
    async get_candles(a) { const r = await call('GET', '/api/candles' + qs({ symbol: a.symbol, timeframe: a.timeframe, limit: a.limit, from: a.from, to: a.to })); if (!r.ok) fail(r); return r.json; },
    async annotate(a) {
      const r = await call('POST', '/api/annotations', { symbol: a.symbol, kind: a.kind, t1: a.t1, p1: a.p1, t2: a.t2, p2: a.p2, label: a.label, expires_in_s: a.expires_in_s, source: { name: source } }, true);
      if (!r.ok) fail(r); return r.json;
    },
    async clear_annotations(a) {
      const sym = String(a.symbol ?? '');
      if (typeof a.id === 'string') { const r = await call('DELETE', `/api/annotations/${encodeURIComponent(a.id)}${qs({ symbol: sym })}`, undefined, true); if (!r.ok) fail(r); return { removed: [a.id] }; }
      const list = await call('GET', '/api/annotations' + qs({ symbol: sym })); if (!list.ok) fail(list);
      const mine = ((list.json.annotations as Array<{ id: string; source?: { type?: string; name?: string } }>) ?? []).filter((x) => x.source?.type === 'agent' && (a.all === true || x.source?.name === source)), removed: string[] = [];
      for (const x of mine) { const r = await call('DELETE', `/api/annotations/${encodeURIComponent(x.id)}${qs({ symbol: sym })}`, undefined, true); if (r.ok) removed.push(x.id); }
      return { removed, kept_human_and_other_agent_annotations: !a.all };
    },
  };

  /** One JSON-RPC message in, one response out (null for notifications). */
  async function handle(msg: Rpc): Promise<Json | null> {
    const id = msg.id ?? null, ok = (result: unknown): Json => ({ jsonrpc: '2.0', id, result: result as Json }), err = (code: number, message: string): Json => ({ jsonrpc: '2.0', id, error: { code, message } });
    if (msg.id === undefined) return null; // notification (initialized, cancelled ...)
    switch (msg.method) {
      case 'initialize': { const want = msg.params?.protocolVersion as string | undefined; return ok({ protocolVersion: want && VERSIONS.includes(want) ? want : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: 'live-chart', version: '1.0.0' }, instructions: 'Read the chart with get_chart_state and get_candles, then annotate it. Candles carry provenance: treat patched, backfilled or confidence "reduced" bars with lower confidence.' }); }
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: TOOLS });
      case 'tools/call': {
        const name = String(msg.params?.name ?? ''), fn = tools[name]; if (!fn) return err(-32602, `Unknown tool: ${name}`);
        try { const out = await fn((msg.params?.arguments as Json) ?? {}); return ok({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], isError: false }); }
        catch (e) { return ok({ content: [{ type: 'text', text: (e as Error).message }], isError: true }); }
      }
      default: return err(-32601, `Method not found: ${msg.method}`);
    }
  }
  return { handle, tools: TOOLS };
}
