import { describe, it, expect } from 'vitest';
import { createExplainer, SYSTEM_PROMPT } from './explain';
import type { Snapshot } from './snapshot';

const snap = { symbol: 'SIM:BTC/USD', interval: '1m', asOf: '2026-01-05T00:00:00.000Z', summary: 'template summary.' } as unknown as Snapshot;
const ok = (parts: unknown[]) => new Response(JSON.stringify({ candidates: [{ content: { parts } }] }), { status: 200 });
type Call = { url: string; init: RequestInit };
const rig = (...replies: Array<Response | Error | (() => Promise<Response>)>) => {
  const calls: Call[] = []; const logs: string[] = []; let t = 1_000_000;
  const fetch = (async (url: string, init: RequestInit) => { calls.push({ url, init }); const r = replies[calls.length - 1] ?? new Error('no more replies'); if (r instanceof Error) throw r; return typeof r === 'function' ? r() : r; }) as unknown as typeof globalThis.fetch;
  return { calls, logs, advance: (ms: number) => { t += ms; }, make: (o: Parameters<typeof createExplainer>[0] = {}) => createExplainer({ apiKey: 'secret-key', fetch, now: () => t, log: (m) => logs.push(m), ...o }) };
};
const build = () => snap;

describe('explainer', () => {
  it('primary answers: sends the system prompt, snapshot JSON, key in a header and no sampling params', async () => {
    const r = rig(ok([{ text: 'Price rose.' }])); const out = await r.make().explain('k', build);
    expect(out).toEqual({ text: 'Price rose.', source: 'primary', model: 'gemini-3.8-flash' });
    const { url, init } = r.calls[0], body = JSON.parse(String(init.body));
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent'); expect(url).not.toContain('secret-key');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('secret-key');
    expect(body.systemInstruction.parts[0].text).toBe(SYSTEM_PROMPT); expect(JSON.parse(body.contents[0].parts[0].text)).toEqual(snap);
    expect(body.generationConfig).toEqual({ thinkingConfig: { thinkingLevel: 'LOW' } });
    expect(r.logs.some((l) => l.includes('primary model gemini-3.8-flash answered'))).toBe(true);
  });
  it('skips thought parts and joins the rest', async () => {
    const out = await rig(ok([{ text: 'hidden', thought: true }, { text: 'Part one. ' }, { text: 'Part two.' }])).make().explain('k', build);
    expect(out?.text).toBe('Part one. Part two.');
  });
  it('429, timeout, HTTP error and empty text on the primary all fall through to the backup', async () => {
    for (const bad of [new Response('{}', { status: 429 }), Object.assign(new Error('t'), { name: 'TimeoutError' }), new Response('{}', { status: 500 }), ok([{ text: '  ' }]), new Response('{"candidates":[]}', { status: 200 })]) {
      const r = rig(bad, ok([{ text: 'From backup.' }])); const out = await r.make().explain('k', build);
      expect(out).toEqual({ text: 'From backup.', source: 'backup', model: 'gemini-3.5-flash-lite' }); expect(r.calls[1].url).toContain('/gemini-3.5-flash-lite:');
    }
  });
  it('both models failing returns the template summary, and the key never appears in logs', async () => {
    const r = rig(new Error('boom'), new Response('{}', { status: 503 })); const out = await r.make().explain('k', build);
    expect(out).toEqual({ text: 'template summary.', source: 'fallback', model: 'template' }); expect(r.logs.join('\n')).not.toContain('secret-key');
  });
  it('no key: no network call, template summary', async () => {
    const r = rig(); const out = await r.make({ apiKey: '' }).explain('k', build);
    expect(out?.source).toBe('fallback'); expect(r.calls).toHaveLength(0);
  });
  it('model names come from options (models/ prefix tolerated) and are validated', async () => {
    const r = rig(ok([{ text: 'x' }])); await r.make({ model: 'models/my-model' }).explain('k', build); expect(r.calls[0].url).toContain('/models/my-model:generateContent');
    const bad = rig(); const out = await bad.make({ model: '../evil?x=', backupModel: 'a/b' }).explain('k', build);
    expect(out?.source).toBe('fallback'); expect(bad.calls).toHaveLength(0);
  });
  it('caches for 45 s per key, then asks again; other keys are separate', async () => {
    const r = rig(ok([{ text: 'one' }]), ok([{ text: 'two' }]), ok([{ text: 'three' }])); const ex = r.make();
    expect((await ex.explain('a', build))?.text).toBe('one'); r.advance(44_000); expect((await ex.explain('a', build))?.text).toBe('one'); expect(r.calls).toHaveLength(1);
    expect((await ex.explain('b', build))?.text).toBe('two'); r.advance(2_000); expect((await ex.explain('a', build))?.text).toBe('three'); expect(r.calls).toHaveLength(3);
  });
  it('concurrent requests for one key share one upstream call; no data returns null and is not cached', async () => {
    const r = rig(ok([{ text: 'once' }])); const ex = r.make();
    const [a, b] = await Promise.all([ex.explain('k', build), ex.explain('k', build)]); expect(a).toBe(b); expect(r.calls).toHaveLength(1);
    expect(await ex.explain('empty', () => null)).toBeNull();
  });
});
