#!/usr/bin/env node
/** Run: CHART_API_URL=https://... API_WRITE_TOKEN=... node dist/mcp/index.js  (stdio MCP server) */
import { createInterface } from 'node:readline';
import { createMcp } from './server';

const baseUrl = process.env.CHART_API_URL ?? `http://127.0.0.1:${process.env.PORT ?? 8080}`;
const mcp = createMcp({ baseUrl, token: process.env.API_WRITE_TOKEN, sourceName: process.env.MCP_SOURCE_NAME });
const rl = createInterface({ input: process.stdin }), pending = new Set<Promise<void>>();
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n'); return; }
  const p: Promise<void> = mcp.handle(msg).then((res) => { if (res) process.stdout.write(JSON.stringify(res) + '\n'); }).finally(() => pending.delete(p)); pending.add(p);
});
rl.on('close', () => void Promise.allSettled([...pending]).then(() => process.exit(0))); // finish in-flight calls before exiting
console.error(`live-chart MCP server ready, talking to ${baseUrl}`); // stderr only: stdout is the protocol
