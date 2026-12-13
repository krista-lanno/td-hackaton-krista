import { fileURLToPath } from 'node:url';
import { Hub, type FeedGroup } from './hub';
import { createApp } from './app';
import { MockFeed } from '../adapters/mock-feed';
import { TwelveDataFeed } from '../adapters/twelvedata';

const env = process.env;
const PORT = Number(env.PORT) || 8080, HOST = '0.0.0.0';
const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);
const key = env.TWELVEDATA_API_KEY?.trim();
// Trial symbols from the Twelve Data docs (Basic/Grow plans stream only these, max 8). Override with SYMBOLS=...
const liveSymbols = (env.SYMBOLS ?? 'BTC/USD,ETH/BTC,EUR/USD,USD/JPY,AAPL,QQQ').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 8);

const groups: FeedGroup[] = [];
if (key && env.FEED !== 'mock') groups.push({ id: 'td', kind: 'live', symbols: liveSymbols, feed: new TwelveDataFeed({ apiKey: key, creditsPerMin: Number(env.TD_CREDITS_PER_MIN) || 8 }) });
// Simulated symbols are always on: markets close (it is Sunday), the demo must not depend on that.
if (env.SIM !== '0') groups.push({ id: 'sim', kind: 'simulated', symbols: ['SIM:BTC/USD', 'SIM:EUR/USD', 'SIM:AAPL'], feed: new MockFeed({ symbols: [{ symbol: 'SIM:BTC/USD', start: 91000, vol: 1 }, { symbol: 'SIM:EUR/USD', start: 1.0825, vol: 0.12 }, { symbol: 'SIM:AAPL', start: 248.5, vol: 0.4 }] }) });

const hub = new Hub(groups, log);
const app = createApp({ hub, staticRoot: fileURLToPath(new URL('../client', import.meta.url)), writeToken: env.API_WRITE_TOKEN?.trim() || undefined, log, health: () => ({ liveFeedConfigured: groups.some((g) => g.kind === 'live'), keyPresent: !!key, feedForcedToMock: env.FEED === 'mock', simulated: groups.some((g) => g.kind === 'simulated'), writesEnabled: !!env.API_WRITE_TOKEN?.trim(), upstream: groups.filter((g) => g.kind === 'live').map((g) => (g.feed as unknown as { debug?: () => unknown }).debug?.() ?? null) }) });
hub.start();
app.listen(PORT, HOST).then((p) => log(`listening on ${HOST}:${p}; feeds: ${groups.map((g) => `${g.id}(${g.symbols.length})`).join(', ') || 'none'}; writes ${env.API_WRITE_TOKEN ? 'enabled' : 'disabled'}`));

const stop = () => { void app.close().then(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
process.on('unhandledRejection', (e) => log(`unhandledRejection: ${(e as Error)?.message ?? 'unknown'}`));
