import type { Snapshot } from './snapshot';

export type ExplainSource = 'primary' | 'backup' | 'fallback';
export interface ExplainResult { text: string; source: ExplainSource; model: string }
export interface Explainer { explain(cacheKey: string, build: () => Snapshot | null): Promise<ExplainResult | null> }
export interface ExplainerOpts {
  /** GEMINI_API_KEY. Without it every answer is the template summary. Server side only, never sent to a browser. */
  apiKey?: string; model?: string; backupModel?: string;
  primaryTimeoutMs?: number; backupTimeoutMs?: number; ttlMs?: number;
  fetch?: typeof fetch; now?: () => number; log?: (m: string) => void;
}

export const DEFAULT_MODEL = 'gemini-3.8-flash', DEFAULT_BACKUP_MODEL = 'gemini-3.5-flash-lite';
export const SYSTEM_PROMPT = 'You explain what changed on a market chart in 2-3 short plain sentences for a trader. Use ONLY the facts in the JSON. Do not invent numbers, news, or causes. No financial advice.';
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_TEXT = 800;

const cleanModel = (m?: string): string => (m ?? '').trim().replace(/^models\//, '');
const reason = (e: unknown): string => ((e as Error)?.name === 'TimeoutError' ? 'timeout' : String((e as Error)?.message ?? e).slice(0, 80));

/**
 * Explains a snapshot with Gemini over plain REST (no SDK, so the runtime image keeps its single dependency).
 * Chain: primary model, then backup model, then the snapshot's own template summary. Never throws for a Gemini problem.
 * Results are cached per key for `ttlMs`, and concurrent requests for one key share a single upstream call.
 */
export function createExplainer(o: ExplainerOpts = {}): Explainer {
  const f = o.fetch ?? fetch, now = o.now ?? Date.now, log = o.log ?? (() => {}), ttl = o.ttlMs ?? 45_000;
  const apiKey = o.apiKey?.trim() || undefined;
  const chain = [
    { source: 'primary' as const, model: cleanModel(o.model) || DEFAULT_MODEL, ms: o.primaryTimeoutMs ?? 5000 },
    { source: 'backup' as const, model: cleanModel(o.backupModel) || DEFAULT_BACKUP_MODEL, ms: o.backupTimeoutMs ?? 4000 },
  ];
  const cache = new Map<string, { at: number; r: ExplainResult }>(), inflight = new Map<string, Promise<ExplainResult | null>>();

  async function ask(model: string, snap: Snapshot, ms: number): Promise<string> {
    if (!/^[\w.-]+$/.test(model)) throw new Error('invalid model name');
    // Key in a header, not the URL (URLs end up in logs). No temperature/top_p/top_k: the docs say they are ignored on Gemini 3.6 Flash and newer.
    // thinkingLevel LOW is accepted by every Gemini 3.x model in the docs table (MINIMAL is not available on 3.8 Flash), and keeps the answer fast.
    const res = await f(`${ENDPOINT}/${model}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey! }, signal: AbortSignal.timeout(ms),
      body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] }, contents: [{ role: 'user', parts: [{ text: JSON.stringify(snap) }] }], generationConfig: { thinkingConfig: { thinkingLevel: 'LOW' } } }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown; thought?: boolean }> } }> };
    const text = (j.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text as string).join('').trim();
    if (!text) throw new Error('empty response');
    return text.slice(0, MAX_TEXT);
  }

  async function run(build: () => Snapshot | null): Promise<ExplainResult | null> {
    const snap = build(); if (!snap) return null;
    const tag = `explain ${snap.symbol} ${snap.interval}`;
    if (apiKey) {
      for (const { source, model, ms } of chain) {
        const t0 = now();
        try { const text = await ask(model, snap, ms); log(`${tag}: ${source} model ${model} answered in ${now() - t0} ms`); return { text, source, model }; }
        catch (e) { log(`${tag}: ${source} model ${model} failed (${reason(e)}) after ${now() - t0} ms`); }
      }
    } else log(`${tag}: GEMINI_API_KEY is not set`);
    log(`${tag}: answered with the template summary`);
    return { text: snap.summary, source: 'fallback', model: 'template' };
  }

  return {
    async explain(key, build) {
      const hit = cache.get(key); if (hit && now() - hit.at < ttl) return hit.r;
      let p = inflight.get(key);
      if (!p) {
        p = run(build).then((r) => { if (r) { cache.set(key, { at: now(), r }); for (const [k, v] of cache) if (now() - v.at >= ttl) cache.delete(k); } return r; }).finally(() => inflight.delete(key));
        inflight.set(key, p);
      }
      return p;
    },
  };
}
