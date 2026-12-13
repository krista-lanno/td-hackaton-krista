# PLAN (Tallinn time)
- 11:30 public deployed skeleton (Railway, Dockerfile, /healthz, WS echo)
- 13:30 core (SeriesStore, Aggregator, scales, ViewState) + MockFeed + TwelveDataFeed + server fan-out/history
- 15:30 features: integrity overlay, agent API (/openapi.json, /llms.txt), drag-to-measure
- 16:45 backup demo video recorded
- 17:12 code freeze, running in prod. Last hour: polish + bugs only.
- Status: skeleton deployed 11:14. Core, mock + Twelve Data adapters, server, canvas renderer, input, agent API, demo shell and tests are in and pushed. Remaining: polish, README/DEMO, backup video, final checks.
- Order: skeleton+deploy, core+mock, canvas+input, adapter+server, integrity, agent API, measure, tests, polish.
- Rule: anything over 20 min gets cut and logged.
