# Porting

The core has no DOM. `core/` and `adapters/` (except `server-feed.ts`) run unchanged in Node, which is how the server computes the agent API with the same engine as the browser.

Layers, bottom to top:
- `core/`: SeriesStore (typed columns, order-independent merge), Aggregator (ticks to bars per timeframe), TimeScale / PriceScale, ViewState (immutable), crosshair, measure, stats, integrity log, annotations, Engine (ties them together). Pure TypeScript, no globals except an injectable clock.
- `render/`: `Renderer` takes plain frame data (`StaticFrame`, `OverlayFrame`) and a `Theme` object and draws. Only `render/canvas/renderer.ts` knows about Canvas 2D.
- `input/`, `api/`: the browser glue (pointer events, DOM overlay, rAF loop).

To target another surface (React Native Skia, a Node canvas for server side images, WebGL): implement `render/`'s drawing for that surface and feed it the same frames. To use another framework: wrap `createChart` in a mount/unmount pair, `destroy()` is the unmount.
