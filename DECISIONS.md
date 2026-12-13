# DECISIONS (chose / rejected / why)
1. Deploy host. Chose: Railway, one Node service from Dockerfile (frontend + WS + REST on one port). Rejected: Vercel serverless (cannot hold a persistent WebSocket), Vercel static + Supabase Edge relay (two moving parts, relay timeouts). Render stays as fallback with the same Dockerfile.
2. Server TS. Chose: esbuild bundle of server/index.ts to dist/server/index.js (--packages=external). Rejected: tsx at runtime (extra runtime dependency), Node type stripping (breaks on extensionless imports once core/ is imported).
3. Transport. Chose: plain node:http + ws on the same port, WS at /ws. Rejected: Fastify (not needed for this surface, more deps).
4. Config. Chose: railway.json (Dockerfile builder, healthcheck /healthz), PORT from env, 0.0.0.0. Auto-deploy from main.
5. Secrets. TWELVEDATA_API_KEY and API_WRITE_TOKEN are host env vars only, .env gitignored, key never sent to the browser.
6. Verification. The Dockerfile itself was NOT built locally (no Docker daemon in the dev sandbox). Verified instead: `npm ci && npm run build && PORT=8099 npm start`, /healthz and / and 404 respond. First Railway build is the real Docker test.
