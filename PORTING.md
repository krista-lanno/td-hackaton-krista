# Porting

The core has no DOM. `core/` and `adapters/` (except `server-feed.ts`) run unchanged in Node, which is how the server computes the agent API with the same engine as the browser.

Layers, bottom to top:
- `core/`: SeriesStore (typed columns, order-independent merge), Aggregator (ticks to bars per timeframe), TimeScale / PriceScale, ViewState (immutable), crosshair, measure, stats, integrity log, annotations, Engine (ties them together). Pure TypeScript, no globals except an injectable clock.
- `render/`: `Renderer` takes plain frame data (`StaticFrame`, `OverlayFrame`) and a `Theme` object and draws. Only `render/canvas/renderer.ts` knows about Canvas 2D.
- `input/`, `api/`: the browser glue (pointer events, DOM overlay, rAF loop).

To target another surface (React Native Skia, a Node canvas for server side images, WebGL): implement `render/`'s drawing for that surface and feed it the same frames. To use another framework: wrap `createChart` in a mount/unmount pair, `destroy()` is the unmount.

## Golden fixtures: how to prove a port is correct

`core/fixtures/time-scale.json` and `core/fixtures/price-scale.json` are generated from the TypeScript core (`npm run fixtures`) and checked into the repo. Each file is `{version, description, tolerance, functions}`; `functions` maps a function name to a list of `{in, out}` cases. A port reads the JSON, calls its own implementation with `in`, and compares with `out`.

- Time scale: `xOfIndex`, `indexAtX` (bar index <-> x), `visibleRange`, `timeAtIndex`, `indexAtTime` (including holes and an empty series).
- Price scale: `fitRange` (visible range fit), `fitVisible` (visibleRange then fitRange, as a frame does it), `makePriceScale` (padding, flat ranges, log fallback), `priceToY`, `yToPrice`, `niceTicks` (1-2-5 ticks, linear and log), `decimalsForStep`.
- Compare numbers with `|a-b| <= abs + rel*|b|` (the file states abs 1e-9, rel 1e-12). Plus, minus, times and divide are exact in IEEE doubles, but `log`, `exp`, `pow` and `log10` may differ by an ulp between languages, which is what the tolerance is for. Non-finite inputs are the strings `"Infinity"` and `"NaN"`.
- `core/fixtures.test.ts` is the reference consumer: it reads only the JSON. It also fails if the files are stale, so changing the math without regenerating breaks the build.
- Dart and Flutter map directly: `Canvas.drawRect`, `drawLine` and `drawParagraph` cover everything `render/canvas/renderer.ts` does, and the renderer only receives plain frame data plus a Theme object.

Status: the fixtures and the consumer test ship. A Dart implementation of the two scales is deliberately not included: it could not be run against the fixtures in the build environment, and an untested port would prove nothing.
