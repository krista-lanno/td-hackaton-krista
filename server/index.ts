import { fileURLToPath } from 'node:url';
import { Hub, type FeedGroup } from './hub';
import { createApp } from './app';
import { MockFeed } from '../adapters/mock-feed';
import { TwelveDataFeed } from '../adapters/twelvedata';
import { FaultInjector } from '../adapters/fault-injector';
import { createExplainer } from './explain';

const env = process.env;
const PORT = Number(env.PORT) || 8080, HOST = '0.0.0.0';
const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);
const key = env.TWELVEDATA_API_KEY?.trim();
// Trial symbols from the Twelve Data docs (Basic/Grow plans stream only these, max 8). Override with SYMBOLS=...
const liveSymbols = (env.SYMBOLS ?? 'BTC/USD,EUR/USD,USD/JPY,AAPL,QQQ').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 8);

const groups: FeedGroup[] = [];
if (key && env.FEED !== 'mock') groups.push({ id: 'td', kind: 'live', symbols: liveSymbols, feed: new TwelveDataFeed({ apiKey: key, creditsPerMin: Number(env.TD_CREDITS_PER_MIN) || 8 }) });
// The deterministic mock is a DEV FALLBACK: on only without a key (or SIM=1). With a key the product shows the real stream only.
if (env.SIM === '1' || (env.SIM !== '0' && groups.length === 0)) groups.push({ id: 'sim', kind: 'simulated', symbols: ['SIM:BTC/USD', 'SIM:EUR/USD', 'SIM:AAPL'], feed: new MockFeed({ symbols: [{ symbol: 'SIM:BTC/USD', start: 91000, vol: 1 }, { symbol: 'SIM:EUR/USD', start: 1.0825, vol: 0.12 }, { symbol: 'SIM:AAPL', start: 248.5, vol: 0.4 }] }) });
// Every feed is wrapped in a FaultInjector sitting upstream of the hub. Idle it is a pass-through; POST /api/debug/fault drives it.
const debugFaults = env.DEBUG_FAULTS !== '0';
for (const g of groups) { const inj = new FaultInjector(g.feed); g.faults = inj; g.feed = inj; }

const hub = new Hub(groups, log);
const app = createApp({ hub, staticRoot: fileURLToPath(new URL('../client', import.meta.url)), writeToken: env.API_WRITE_TOKEN?.trim() || undefined, explainer: createExplainer({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, backupModel: env.GEMINI_MODEL_BACKUP, log }), trustProxyHops: env.TRUST_PROXY_HOPS === undefined ? 1 : Number(env.TRUST_PROXY_HOPS) || 0, allowedOrigins: (env.WS_ALLOWED_ORIGINS ?? '').split(',').map((x) => x.trim()).filter(Boolean), log, debugFaults, health: () => ({ liveFeedConfigured: groups.some((g) => g.kind === 'live'), keyPresent: !!key, feedForcedToMock: env.FEED === 'mock', simulated: groups.some((g) => g.kind === 'simulated'), writesEnabled: !!env.API_WRITE_TOKEN?.trim(), geminiKeyPresent: !!env.GEMINI_API_KEY?.trim(), debugFaults, upstream: groups.filter((g) => g.kind === 'live').map((g) => (g.faults as unknown as { inner?: { debug?: () => unknown } })?.inner?.debug?.() ?? null) }) });
hub.start();
app.listen(PORT, HOST).then((p) => log(`listening on ${HOST}:${p}; feeds: ${groups.map((g) => `${g.id}(${g.symbols.length})`).join(', ') || 'none'}; writes ${env.API_WRITE_TOKEN ? 'enabled' : 'disabled'}`));

const stop = () => { void app.close().then(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
process.on('unhandledRejection', (e) => log(`unhandledRejection: ${(e as Error)?.message ?? 'unknown'}`));
