export const API_VERSION = '1.0.0';
const sym = { name: 'symbol', in: 'query', required: true, schema: { type: 'string', example: 'BTC/USD' }, description: 'Symbol as listed by /api/symbols. Simulated symbols are prefixed SIM:.' };
const tf = { name: 'timeframe', in: 'query', schema: { type: 'string', enum: ['1m', '5m', '15m', '1h', '1d'], default: '1m' } };
const err = { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
const ok = (ref: string) => ({ description: 'OK', content: { 'application/json': { schema: { $ref: `#/components/schemas/${ref}` } } } });

export function openapi(baseUrl: string) {
  return {
    openapi: '3.1.0',
    info: { title: 'Live chart agent API', version: API_VERSION, description: 'Read market candles and computed stats, see what the human is looking at, and draw annotations on their chart. Times are ISO 8601 UTC, prices are in the quote currency of the symbol. Reads are open; writes need a bearer token.' },
    servers: [{ url: baseUrl }],
    paths: {
      '/api/symbols': { get: { operationId: 'listSymbols', summary: 'Symbols, feed kind and last price', responses: { 200: ok('Symbols') } } },
      '/api/candles': { get: { operationId: 'getCandles', summary: 'OHLCV candles for a range', parameters: [sym, tf, { name: 'from', in: 'query', schema: { type: 'string', format: 'date-time' } }, { name: 'to', in: 'query', schema: { type: 'string', format: 'date-time' } }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000, default: 100 }, description: 'Newest N candles when from is omitted.' }], responses: { 200: ok('Candles'), 400: err, 404: err, 503: err } } },
      '/api/agent/events': { get: { operationId: 'streamEvents', summary: 'Server-Sent Events: bar_closed, gap_detected, reconnected, feed_disconnected, user_measured, viewport_changed', description: 'text/event-stream. Each event has id, event (type), and a JSON data line with {id, type, time, symbol, timeframe, summary, data}. Resume after a drop with the Last-Event-ID header or ?since=<id> (the last 500 events are replayed). Filters: ?types=a,b &symbols=BTC/USD &timeframes=1m,5m.', parameters: [{ name: 'types', in: 'query', schema: { type: 'string' } }, { name: 'symbols', in: 'query', schema: { type: 'string' } }, { name: 'timeframes', in: 'query', schema: { type: 'string' } }, { name: 'since', in: 'query', schema: { type: 'integer' } }], responses: { 200: { description: 'Event stream', content: { 'text/event-stream': { schema: { type: 'string' } } } } } } },
      '/api/stats': { get: { operationId: 'getStats', summary: 'Computed stats (change %, high/low, volatility, trend) plus feed integrity', parameters: [sym, tf, { name: 'bars', in: 'query', schema: { type: 'integer', minimum: 2, maximum: 1000, default: 60 } }], responses: { 200: ok('Stats'), 400: err, 404: err, 503: err } } },
      '/api/integrity': { get: { operationId: 'getIntegrity', summary: 'Feed integrity: gaps, duplicates, out-of-order, late patches, reconnect windows', parameters: [sym, tf], responses: { 200: ok('Integrity'), 404: err, 503: err } } },
      '/api/agent/chart': { get: { operationId: 'getChartSnapshot', summary: 'One-call snapshot of what the chart shows: price, last 20 candles, RSI and MACD with a state label, recent events and a one-sentence summary', description: 'Built from bars the server already holds, no LLM. candlesAgo 0 is the latest candle, which may still be forming. RSI(14) and MACD(12,26,9) are computed for this snapshot only; the chart does not draw them. Indicators are null until there are enough candles.', parameters: [sym, tf], responses: { 200: ok('Snapshot'), 400: err, 404: err, 503: err } } },
      '/api/explain': { post: { operationId: 'explainChart', summary: 'Plain-language explanation of the snapshot (Gemini), with a template fallback', description: 'Body {symbol, interval}. Answers {text, source, model}: source is primary or backup when Gemini answered, fallback when it did not (the text is then the snapshot summary). Cached 45 s per symbol and interval. Never fails because of Gemini.', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['symbol', 'interval'], properties: { symbol: { type: 'string' }, interval: { type: 'string', enum: ['1m', '5m', '15m', '1h', '1d'] } } } } } }, responses: { 200: { description: 'OK', content: { 'application/json': { schema: { type: 'object', properties: { text: { type: 'string' }, source: { type: 'string', enum: ['primary', 'backup', 'fallback'] }, model: { type: 'string' } } } } } }, 400: err, 404: err, 503: err } } },
      '/api/view': { get: { operationId: 'getHumanView', summary: 'What the human is looking at right now (viewport and crosshair)', responses: { 200: ok('View') } } },
      '/api/annotations': {
        get: { operationId: 'listAnnotations', summary: 'Annotations on a symbol (human and agent)', parameters: [sym], responses: { 200: ok('Annotations'), 404: err } },
        post: { operationId: 'createAnnotation', summary: 'Draw a line, zone or note on the human\'s chart; it appears live, labelled with your source name', security: [{ bearer: [] }], requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/AnnotationInput' } } } }, responses: { 201: ok('Annotation'), 400: err, 401: err, 404: err, 503: err } },
      },
      '/api/annotations/{id}': { delete: { operationId: 'deleteAnnotation', summary: 'Remove an annotation', security: [{ bearer: [] }], parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, sym], responses: { 200: { description: 'Removed' }, 401: err, 404: err } } },
    },
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: 'Write token (API_WRITE_TOKEN). Reads need no auth.' } },
      schemas: {
        Error: { type: 'object', required: ['error'], properties: { error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string', example: 'invalid_parameter' }, message: { type: 'string' }, field: { type: 'string' } } } } },
        Symbols: { type: 'object', properties: { symbols: { type: 'array', items: { type: 'object', properties: { symbol: { type: 'string' }, kind: { type: 'string', enum: ['live', 'simulated'] }, feed_status: { type: 'string' }, last_price: { type: ['number', 'null'] }, last_tick_time: { type: ['string', 'null'], format: 'date-time' } } } }, timeframes: { type: 'array', items: { type: 'string' } }, summary: { type: 'string' } } },
        Candles: { type: 'object', properties: { symbol: { type: 'string' }, timeframe: { type: 'string' }, units: { type: 'object' }, count: { type: 'integer' }, candles: { type: 'array', items: { type: 'object', properties: { time: { type: 'string', format: 'date-time', description: 'Bucket start (UTC)' }, open: { type: 'number' }, high: { type: 'number' }, low: { type: 'number' }, close: { type: 'number' }, volume: { type: 'number', description: '0 when the source has no volume' }, provenance: { $ref: '#/components/schemas/Provenance' } } } }, summary: { type: 'string' } } },
        Stats: { type: 'object', description: 'See example in /llms.txt. volatility_pct_per_bar is the standard deviation of per-bar log returns of closes in percent.' },
        Provenance: { type: 'object', description: 'Where this bar came from and how much to trust it. Treat confidence "reduced" bars (patched, backfilled, or with late ticks) with lower confidence.', properties: { source: { type: 'string', enum: ['history', 'live', 'backfill'], description: 'Origin of the most recent data merged into the bar. history = REST candles, live = streamed ticks, backfill = REST candles merged after a reconnect to fill a window the stream missed.' }, ticks: { type: 'integer', description: 'Live ticks merged into the bar (0 for pure history bars).' }, first_tick: { type: ['string', 'null'], format: 'date-time' }, last_tick: { type: ['string', 'null'], format: 'date-time' }, late_ticks: { type: 'integer' }, duplicates: { type: 'integer', description: 'Exact duplicate ticks dropped for this bar.' }, patched: { type: 'boolean', description: 'The bar was modified after it had closed.' }, backfilled: { type: 'boolean' }, confidence: { type: 'string', enum: ['normal', 'reduced'] } } },
        Snapshot: { type: 'object', description: 'symbol, interval, asOf, price {last, change, changePct, windowCandles, high, low}, candles [[time, o, h, l, c, v] x20], indicators {rsi14 {value, state}, macd {macd, signal, histogram, state}}, events [{type, text, candlesAgo}], summary.' },
        Integrity: { type: 'object' }, View: { type: 'object' }, Annotations: { type: 'object' }, Annotation: { type: 'object' },
        AnnotationInput: { type: 'object', required: ['symbol', 'kind', 't1', 'p1', 'source'], properties: { symbol: { type: 'string' }, expires_in_s: { type: 'integer', minimum: 1, maximum: 604800, description: 'Optional. The annotation removes itself from every chart after this many seconds.' }, expires_at: { type: 'string', format: 'date-time', description: 'Optional alternative to expires_in_s (within 7 days).' }, kind: { type: 'string', enum: ['line', 'zone', 'note'] }, t1: { type: 'string', format: 'date-time' }, p1: { type: 'number', description: 'Price at t1 (zone: first price bound)' }, t2: { type: 'string', format: 'date-time', description: 'Required for line and zone' }, p2: { type: 'number', description: 'Required for line and zone (zone: second price bound)' }, label: { type: 'string', maxLength: 200 }, source: { type: 'object', required: ['name'], properties: { name: { type: 'string', maxLength: 40, example: 'my-agent' } } } } },
      },
    },
  };
}

export function llmsTxt(baseUrl: string): string {
  return `# Live chart agent API

> Read live market candles and computed stats, see what the human is looking at, and annotate their chart. JSON only, ISO 8601 UTC times, prices in the symbol's quote currency, errors as {"error":{"code","message","field?"}}.
OpenAPI: ${baseUrl}/openapi.json

## Read (no auth)
- GET ${baseUrl}/api/symbols : symbols, feed kind (live | simulated), last price
- GET ${baseUrl}/api/candles?symbol=BTC/USD&timeframe=1m&limit=100 : OHLCV candles (optional from/to ISO). Oldest first. Every candle carries a 'provenance' object (see Data confidence).
- GET ${baseUrl}/api/stats?symbol=BTC/USD&timeframe=1m&bars=60 : change %, high/low, volatility, trend, feed integrity, and a plain-language "summary"
- GET ${baseUrl}/api/integrity?symbol=BTC/USD&timeframe=1m : gaps (missing vs market closure), duplicates dropped, out-of-order, late patches, reconnect windows
- GET ${baseUrl}/api/agent/chart?symbol=BTC/USD&timeframe=1m : one-call snapshot: price, last 20 candles as [time,o,h,l,c,v], RSI and MACD with a state label, recent events (crossovers, new 20-candle high/low, volume spike, each with candlesAgo) and a one-sentence 'summary'. candlesAgo 0 is the latest candle, still forming.
- POST ${baseUrl}/api/explain {"symbol":"BTC/USD","interval":"1m"} : the same snapshot explained in 2-3 plain sentences. Returns {text, source, model}; source 'fallback' means Gemini did not answer and text is the template summary.
- GET ${baseUrl}/api/view : what the human is looking at now (symbol, timeframe, visible time range, crosshair)
- GET ${baseUrl}/api/annotations?symbol=BTC/USD

## Live events (SSE): react instead of polling
GET ${baseUrl}/api/agent/events?types=bar_closed,gap_detected&symbols=BTC/USD&timeframes=1m
Event types: bar_closed (previous bar is final, with provenance), gap_detected (bars missing: kind "missing" is a data problem, "closure" is a market closure), feed_disconnected, reconnected (a REST backfill started; filled bars are marked backfill), user_measured (the human saved a measure: change_pct, bars, max_drawdown_pct ...), viewport_changed (what the human is looking at).
Every event is {id, type, time, symbol, timeframe, summary, data}; "summary" is one plain sentence. Resume with the Last-Event-ID header or ?since=ID (last 500 events replayed).
Example: curl -N "${baseUrl}/api/agent/events?types=user_measured"

## Feed states
feed_state / feed_status is one of: live, stale, quiet, reconnecting, connecting, closed, error. "stale" means a symbol that should tick (crypto) has gone silent: a problem. "quiet" means the connection is healthy but this symbol is not trading right now (FX or equities off hours, weekends): normal, not a fault. Judge a quiet symbol by last_tick_age_seconds and the last candle, not by the state alone.

## Data confidence (read this before drawing conclusions)
Each candle has 'provenance': 'source' (history | live | backfill), 'ticks' (live ticks merged), 'first_tick'/'last_tick', 'late_ticks', 'duplicates', 'patched', 'backfilled', and 'confidence' ("normal" | "reduced").
- Treat bars with confidence "reduced" (patched after they closed, filled in by a backfill, or containing late ticks) with LOWER CONFIDENCE: their high/low/close may still change or may be approximations.
- The last candle is still forming. A bar with ticks = 0 comes from REST history only.
- /api/stats returns 'provenance.reduced_confidence_bars' for its window so you can see at a glance how much of it to trust.

## Write (Authorization: Bearer <token>)
- POST ${baseUrl}/api/annotations  {"symbol":"BTC/USD","kind":"zone","t1":"2026-01-05T10:00:00Z","p1":91000,"t2":"2026-01-05T11:00:00Z","p2":91500,"label":"support","expires_in_s":900,"source":{"name":"my-agent"}}
  kind is line | zone | note. line and zone need t2 and p2. expires_in_s (optional, 1..604800) makes it self-remove from every chart. It appears live on the human's chart as an "agent" chip with your source name.
- DELETE ${baseUrl}/api/annotations/{id}?symbol=BTC/USD

## Notes
- Symbols starting with SIM: are simulated (always open, ~1 tick/s). Others come from Twelve Data; markets close, so holes can be market closures rather than data problems; integrity says which.
- Candle volume is 0 when the source does not provide it. The last candle is still forming.
- Reads are rate limited per IP (HTTP 429). Writes need the bearer token; without a configured token the server answers 503.
`;
}
