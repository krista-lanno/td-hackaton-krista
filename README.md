# Live chart, from scratch

A small canvas charting library (TypeScript, no chart dependencies, no framework) plus a server that lets AI agents read the same market data and annotate the human's chart. Live demo: https://td-hackaton-krista-production.up.railway.app (the harness with the fault buttons is at `/demo`).

## Quickstart

```ts
import { createChart, MockFeed } from './api/index';
import theme from './demo/theme.json';                       // or pass your own Theme object
const chart = createChart(document.getElementById('chart')!, { symbol: 'EUR/USD', timeframe: '1m', theme: theme.themes.dark, feed: new MockFeed() });
// later: chart.destroy();
```

That is the whole thing: history loads, live ticks apply, and `destroy()` removes every listener, frame, timer and socket. See `examples/vanilla.html` for the same in a plain HTML page.

No bundler on the consumer side? `npm run build:lib` writes `dist/lib/chart.esm.js` and `dist/lib/chart.iife.js` (global `LiveChart`, about 22 KB gzipped, MockFeed included). A plain `<script src="chart.iife.js">` page can call `LiveChart.createChart(el, { symbol, timeframe, theme })` and then drive it with `setHistory`, `push`, `resize` and `destroy` alone, with no feed object at all.

Run it: `npm i && npm run dev` (frontend on :5173, proxies to the server) and `npm run dev:server`, or `npm run build && npm start` (what Railway runs).

## API

`createChart(container, options)` returns a `Chart`.

| Call | What it does |
| --- | --- |
| `setHistory(tf, bars)` | Replace/merge history for a timeframe. Order of bars does not matter, duplicates merge. |
| `push(tick)` | Apply one live tick `{symbol, ts, price, volume?}`. Late, duplicate and out-of-order ticks are handled and counted. |
| `setTimeframe(tf)` / `setSymbol(s)` | Switch. History is fetched once per symbol and timeframe. |
| `setTheme(theme)` | Plain object of colours, no colours live in render code. |
| `resize()` | Also automatic through a ResizeObserver. |
| `getSnapshot()` | What the chart currently shows, as plain data (this is what the agent API serves). |
| `addAnnotation(a)` / `removeAnnotation(id)` / `setAnnotations(list)` | Human or agent annotations. |
| `on(evt, fn)` / `off(evt, fn)` | `view`, `crosshair`, `status`, `timeframe`, `measure`, `annotate`, `annotation:remove`, `error`. |
| `destroy()` | Idempotent. Removes listeners, rAF loop, timers, observers, DOM, and closes the feed it was given. |

Options: `symbol`, `timeframe`, `theme`, `feed` (a `FeedAdapter`), `loader` (custom history source), `gapPolicy`, `maxBars` (default 20,000 per timeframe), `touchAction` (`'none'` default, `'pan-y'` for embedding in scrolling pages), `remoteAnnotations`, `tzOffset`.

Input (also in the **Help** button): wheel / pinch to zoom, drag to pan, hover or long-press for the crosshair, shift-drag (or long-press then drag on touch) to measure, double-click or double-tap to reset, `Esc` cancels a measure, `End` jumps to live, arrow keys and `+`/`-` work, `1`..`5` switch timeframe.

### Feed adapters

`FeedAdapter` is a small interface (`connect`, `subscribe`, `onTick`, `onStatus`, `history`, `close`). Included: `MockFeed` (deterministic, no network), `FaultInjector` (wraps any feed: drop, duplicate, reorder, late patch, skipped interval, message burst), `ServerFeed` (browser to our server), `TwelveDataFeed` (server side only, holds the API key).

## Agent API

The server keeps one upstream connection to Twelve Data, runs the same core as the browser, and exposes it over REST: `/api/symbols`, `/api/candles`, `/api/stats`, `/api/integrity`, `/api/view` (what the human is looking at), `/api/agent/chart` (snapshot), `/api/explain`, `/api/annotations` (agents POST, with a bearer token from `API_WRITE_TOKEN`; reads are open). Machine-readable docs: `/openapi.json` and `/llms.txt`. Agent annotations show up live on the human's chart as a blue chip labelled `agent` with the source name, and can expire on their own (`expires_in_s`).

Every candle carries **provenance**: `source` (history / live / backfill), tick count, first and last tick time, late and duplicate counts, a `patched` flag and a `confidence` (`normal` or `reduced`). Agents should treat patched and backfilled bars with lower confidence.

`GET /api/agent/chart?symbol=BTC/USD&timeframe=1m` is the one-call version: price and change, the last 20 candles as `[time, o, h, l, c, v]`, RSI(14) and MACD(12,26,9) with a state label (`overbought` / `oversold` / `neutral`, `bullish` / `bearish`), recent events with `candlesAgo` (MACD cross, RSI entering or leaving a zone, new 20-candle high or low, volume spike) and a one-sentence `summary`. It is built from the bars the server already holds, with no LLM. The two indicators are computed for this snapshot only; the chart does not draw them. Real Twelve Data symbols have volume 0, so they never report a volume spike.

Agents do not have to poll. `GET /api/agent/events` is a Server-Sent Events stream (`curl -N`) with `bar_closed`, `gap_detected`, `feed_disconnected`, `reconnected`, `user_measured` (with the numbers the human measured) and `viewport_changed`. Each event has a one-sentence `summary`, resumes with `Last-Event-ID`, and filters by `types`, `symbols`, `timeframes`.

### Explain (Gemini, optional)

The **Explain** button (and `POST /api/explain` with `{"symbol":"BTC/USD","interval":"1m"}`) turns that snapshot into two or three plain sentences. The server calls Gemini; the key never reaches the browser, and it is only called when someone clicks, never per tick. The answer is `{text, source, model}`:

- `source: "primary"`: `GEMINI_MODEL` answered (5 s timeout).
- `source: "backup"`: it timed out, errored, was rate limited (429) or came back empty, and `GEMINI_MODEL_BACKUP` answered (4 s timeout).
- `source: "fallback"`: neither answered, or no key is set. `text` is the snapshot's template summary. The endpoint does not return an error because of Gemini.

The UI shows an "AI generated" label for primary and backup. Results are cached in memory for 45 s per symbol and interval, concurrent requests share one upstream call, and the server logs which model answered.

| Env var | Default | |
| --- | --- | --- |
| `GEMINI_API_KEY` | none | Server side only. `/healthz` shows `geminiKeyPresent` (a boolean, never the key). |
| `GEMINI_MODEL` | `gemini-3.8-flash` | First choice. |
| `GEMINI_MODEL_BACKUP` | `gemini-3.5-flash-lite` | Second choice. |

It calls `generateContent` over plain `fetch` with thinking level `LOW` and no sampling parameters (the docs say `temperature`, `top_p` and `top_k` are ignored on Gemini 3.6 Flash and newer). The model only sees the snapshot JSON and is told to use nothing else.

Quick manual check (use your own URL, or `http://localhost:8080` after `npm run dev:server`):

```sh
curl -s "$URL/api/agent/chart?symbol=BTC/USD&timeframe=1m" | head -c 600
curl -s -X POST "$URL/api/explain" -H 'content-type: application/json' -d '{"symbol":"BTC/USD","interval":"1m"}'
```

### MCP (optional)

`npm run mcp` starts a thin stdio MCP server over the same REST API: `get_chart_state` (what the human is looking at plus stats), `get_candles` (with provenance), `annotate` (with `expires_in_s`), `clear_annotations` (only its own by default). Configure with `CHART_API_URL` and `API_WRITE_TOKEN`; it holds no other credentials and the live data key never goes near it. Client config: `{"command":"node","args":["dist/mcp/index.js"],"env":{"CHART_API_URL":"https://...","API_WRITE_TOKEN":"..."}}`.

## Prove it

Open `/demo?debug`. The panel shows, live: display frames per second against frames the chart actually painted (an idle chart sleeps, about 95 percent of display frames are skipped), bars per draw, draw time, JS heap, and the number of live timers, rAF callbacks, listeners, sockets and observers. **Mount / destroy x50** mounts and destroys 50 charts (each with its own server socket) and reports the before/after counts, which must be identical, plus how many of the 50 destroyed charts the garbage collector actually freed and the exact memory at 10 and 50 cycles (`measureUserAgentSpecificMemory`; the server isolates `?debug` pages for this, and the run takes about 25 s).

The fault buttons on `/demo` act on the **real** stream: the server injects the fault into the feed it relays (`POST /api/debug/fault`), so every browser and every agent sees the same thing. Because a drop or skip silences the stream for everyone, only one of those runs at a time (a second one gets `429 fault_in_progress`), and all faults are capped at 12 per minute per client.

## What the feed-integrity overlay shows

Missing intervals are hatched (market closures are drawn differently from real gaps), late patches flash, a counter tracks duplicates dropped, reconnect windows are marked, the forming bar is drawn outlined and translucent, and a status pill says Live / Stale / Reconnecting / Offline. Nothing is colour-only.

## Honest limits (client side)

- What cannot be protected client-side: anything the chart draws, the user can read. DevTools, a heap snapshot, the WebSocket frames and the public `/api/*` reads all expose the bars, and `chart.engine` is a public property. Client code cannot enforce a data licence or stop scraping, and this repo does not pretend to. What is protected is on the server: the vendor key and the write token live only in host env vars (neither string appears in `dist/client`), there is one upstream connection however many browsers connect, reads are rate limited (240 per minute per IP), writes need the bearer token, and history is cached so no browser can spend vendor credits. The fault endpoint is deliberately unauthenticated in the demo (bounded, see above); set `DEBUG_FAULTS=0` to remove it. The WebSocket refuses cross-site `Origin` headers (add partner sites with `WS_ALLOWED_ORIGINS=https://a.example,https://b.example`); that stops other websites, not a script that omits the header. `?debug` additionally puts the chart on `window.__chart`; the product view puts nothing on `window`.
- Raw bars are held in typed arrays inside the chart instance, not in globals or DOM nodes. Memory is capped per timeframe (`maxBars`, default 20,000); older bars are dropped from the front and the view adjusts.
- Rendering only touches the visible range. Below about 2.5 px per bar candles are decimated to one column per pixel, so a very zoomed-out view shows envelopes, not individual candles.
- The index-based time axis means weekends and closures take no space. Time inside a gap is interpolated, so the x position of a point inside a hole is approximate.
- History is fetched 1000 bars at a time per timeframe. Panning back beyond what was loaded does not yet fetch older data.
- Twelve Data sends no per-tick volume (only day volume), so volume is 0 for real symbols and the volume readout is hidden. Simulated symbols have volume.
- Canvas is not selectable text. A visually hidden `aria-live` region announces status changes, and the chart is keyboard operable, but there is no per-candle screen reader navigation.
- Plan limits are real: on a Basic plan only the trial symbols stream (8 symbols, 1 connection) and REST is 8 credits per minute. The server caches history, single-flights requests and never makes per-client upstream calls.
- Tested in Chromium. Safari and Firefox are untested here.

## Tests

`npm test` (vitest): core (series, aggregation, scales, gaps, measure), adapters, server API, theme contrast and colour-blind checks (`npm run check:contrast`), a `destroy()` leak test that counts listeners, frames, timers, sockets and observers before and after, server tests for the event stream and fault injection, and golden fixtures (`core/fixtures/*.json`, regenerate with `npm run fixtures`) that pin the time-scale and price-scale math for ports.

See `DECISIONS.md` (what was chosen, rejected, why), `PLAN.md`, `PORTING.md`, `DEMO.md`.
