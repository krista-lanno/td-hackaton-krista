import { Probe } from './probe';
import theme from './theme.json';
import { createChart, type Chart } from '../api/index';
import { ServerFeed } from '../adapters/server-feed';
import { TIMEFRAMES, type Timeframe } from '../core/types';
import type { Annotation } from '../core/annotations';
import type { Theme } from '../render/theme';

// ?debug: count timers, rAF, listeners and sockets from the very first line the chart runs (before createChart).
const DEBUG = new URLSearchParams(location.search).has('debug');
const probe = DEBUG ? new Probe().install() : null;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const q = new URLSearchParams(location.search);
const themes = theme.themes as unknown as Record<'dark' | 'light', Theme>;
const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };

// ---- theme: follows prefers-color-scheme, manual toggle persists ----
const ICON_SUN = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="10" cy="10" r="3.6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10 2v2.2M10 15.8V18M2 10h2.2M15.8 10H18M4.3 4.3l1.5 1.5M14.2 14.2l1.5 1.5M4.3 15.7l1.5-1.5M14.2 5.8l1.5-1.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const ICON_MOON = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M16.5 12.2A7 7 0 0 1 7.8 3.5a7 7 0 1 0 8.7 8.7z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';
const mq = matchMedia('(prefers-color-scheme: light)');
let mode: 'dark' | 'light' = (store.get('theme') as 'dark' | 'light' | null) ?? (mq.matches ? 'light' : 'dark');
function applyTheme(chart?: Chart): void {
  const t = themes[mode], s = document.documentElement.style;
  s.setProperty('--bg', t.bg); s.setProperty('--text', t.text); s.setProperty('--muted', t.textMuted); s.setProperty('--border', t.border); s.setProperty('--accent', t.accent); s.setProperty('--accentText', t.accentText); s.setProperty('--focus', t.focus); s.setProperty('--up', t.up); s.setProperty('--warn', t.warnLine);
  document.documentElement.style.colorScheme = mode;
  const b = $('theme'); b.innerHTML = mode === 'dark' ? ICON_SUN : ICON_MOON; b.setAttribute('aria-label', mode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
  chart?.setTheme(t);
}

// ---- feed: our server only (the vendor key never reaches the browser) ----
const serverFeed = new ServerFeed({ url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`, httpBase: location.origin });
const feed = serverFeed; // faults are injected on the SERVER (POST /api/debug/fault), so every viewer and agent sees the same thing
const pickInitial = (): { symbol: string; tf: Timeframe } => {
  const h = decodeURIComponent(location.hash.slice(1)).split('@'); const tf = (h[1] ?? store.get('tf') ?? '1m') as Timeframe;
  return { symbol: h[0] || store.get('symbol') || 'BTC/USD', tf: TIMEFRAMES.includes(tf) ? tf : '1m' };
};
const init = pickInitial();
const tz = (t: number) => -new Date(t).getTimezoneOffset();
const chart = createChart($('chart'), { symbol: init.symbol, timeframe: init.tf, theme: themes[mode], feed, tzOffset: tz, remoteAnnotations: true });
applyTheme(chart);
mq.addEventListener('change', (e) => { if (!store.get('theme')) { mode = e.matches ? 'light' : 'dark'; applyTheme(chart); } });
$('theme').addEventListener('click', () => { mode = mode === 'dark' ? 'light' : 'dark'; store.set('theme', mode); applyTheme(chart); });

// ---- Explain: Gemini runs on our server, and only when the button is clicked (never per tick) ----
const explainBtn = $<HTMLButtonElement>('explain-btn'), explainCard = $('explain'), explainText = $('explain-text'), explainTag = $('explain-tag');
let explainSeq = 0;
/** Also called when symbol or timeframe changes, so BTC's explanation is never shown over EUR/USD, and a late answer is dropped. */
function clearExplain(): void { explainSeq++; explainCard.hidden = true; explainCard.removeAttribute('aria-busy'); explainBtn.disabled = false; explainBtn.textContent = 'Explain'; }
$('explain-close').addEventListener('click', clearExplain);
explainBtn.addEventListener('click', async () => {
  const seq = ++explainSeq, symbol = curSymbol, interval = curTf;
  explainBtn.disabled = true; explainBtn.textContent = 'Explaining…'; explainCard.hidden = false; explainCard.setAttribute('aria-busy', 'true'); explainTag.hidden = true; explainText.textContent = 'Reading the chart…';
  let text = 'Could not get an explanation right now. Try again in a moment.', ai = false;
  try {
    const r = await fetch('/api/explain', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol, interval }), signal: AbortSignal.timeout(15_000) });
    const j = await r.json().catch(() => null) as { text?: string; source?: string; error?: { message?: string } } | null;
    if (r.ok && j?.text) { text = j.text; ai = j.source === 'primary' || j.source === 'backup'; } else if (j?.error?.message) text = j.error.message;
  } catch { /* keeps the message above */ }
  if (seq !== explainSeq) return;
  explainText.textContent = text; explainTag.hidden = !ai; explainCard.removeAttribute('aria-busy'); explainBtn.disabled = false; explainBtn.textContent = 'Explain';
});
// API pages open in a new tab for the symbol and timeframe on screen.
const apiUrl = (path: string, withQuery = true) => (withQuery ? `${path}?symbol=${encodeURIComponent(curSymbol)}&timeframe=${curTf}` : path);
$('agent-view').addEventListener('click', () => { open(apiUrl('/api/agent/chart'), '_blank', 'noopener'); });

// ---- timeframe control ----
const tfBox = $('tf'); let curTf: Timeframe = init.tf, curSymbol = init.symbol;
for (const tf of TIMEFRAMES) { const b = document.createElement('button'); b.type = 'button'; b.textContent = tf; b.dataset.tf = tf; b.setAttribute('aria-pressed', String(tf === curTf)); b.setAttribute('aria-label', `Timeframe ${tf}`); tfBox.append(b); }
function syncTf(): void { clearExplain(); tfBox.style.setProperty('--i', String(TIMEFRAMES.indexOf(curTf))); for (const b of tfBox.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.tf === curTf)); store.set('tf', curTf); history.replaceState(null, '', `#${encodeURIComponent(curSymbol)}@${curTf}`); }
tfBox.addEventListener('click', (e) => { const tf = (e.target as HTMLElement).closest('button')?.dataset.tf as Timeframe | undefined; if (tf) { curTf = tf; chart.setTimeframe(tf); syncTf(); } });
chart.on('timeframe', (tf) => { curTf = tf; syncTf(); });
syncTf();

// ---- symbol picker (filled from the server hello) ----
const picker = $<HTMLSelectElement>('symbol-picker'); picker.setAttribute('aria-label', 'Symbol');
let annotations = new Map<string, Annotation>();
serverFeed.onMessage((m) => {
  if (m.type === 'hello' && picker.options.length === 0) {
    const list = m.symbols as Array<{ symbol: string; kind: string }>;
    const live = list.filter((x) => x.kind === 'live'), mock = list.filter((x) => x.kind !== 'live');
    const add = (parent: HTMLElement, items: typeof list) => { for (const x of items) { const o = document.createElement('option'); o.value = x.symbol; o.textContent = x.symbol.replace(/^SIM:/, ''); parent.append(o); } };
    add(picker, live);
    if (mock.length) { const g = document.createElement('optgroup'); g.label = 'Mock feed (dev)'; add(g, mock); picker.append(g); }
    if (![...picker.options].some((o) => o.value === curSymbol)) { curSymbol = list[0]?.symbol ?? curSymbol; chart.setSymbol(curSymbol); syncTf(); }
    picker.value = curSymbol; $('symbol-name').textContent = curSymbol.replace(/^SIM:/, '');
  } else if (m.type === 'annotations' && m.symbol === curSymbol) { annotations = new Map((m.list as Annotation[]).map((a) => [a.id, a])); chart.setAnnotations([...annotations.values()]); }
  else if (m.type === 'annotation' && m.symbol === curSymbol) {
    if (m.op === 'add') { const a = m.a as Annotation; annotations.set(a.id, a); chart.applyAnnotation(a); } else { annotations.delete(String(m.id)); chart.setAnnotations([...annotations.values()]); }
  }
});
picker.addEventListener('change', () => { curSymbol = picker.value; annotations.clear(); chart.setSymbol(curSymbol); store.set('symbol', curSymbol); $('symbol-name').textContent = curSymbol.replace(/^SIM:/, ''); syncTf(); });

// ---- chart <-> server: view reports for the agent API, human annotations ----
chart.on('view', (v) => serverFeed.send({ type: 'view', symbol: v.symbol, tf: v.tf, fromT: v.fromT, toT: v.toT, bars: v.bars, crosshair: v.crosshair, state: v.state }));
chart.on('annotate', (a) => serverFeed.send({ type: 'annotate', symbol: curSymbol, annotation: a }));
chart.on('annotation:remove', (id) => serverFeed.send({ type: 'remove_annotation', symbol: curSymbol, id }));

// ---- headline price (4 Hz max, never touches layout: fixed ch width) ----
const fmt = (v: number, ref: number) => v.toFixed(ref >= 1000 ? 2 : ref >= 10 ? 3 : 5);
const grouped = (s: string) => { const [a, b] = s.split('.'); return a.replace(/\B(?=(\d{3})+$)/g, ',') + (b !== undefined ? '.' + b : ''); };
setInterval(() => {
  const s = chart.getSnapshot(); if (!s.last) return; const p = s.last.c;
  $('price').textContent = grouped(fmt(p, p));
  const ch = $('change'); if (s.range) { const up = s.range.changePct >= 0; ch.textContent = `${up ? '▲' : '▼'} ${up ? '+' : ''}${s.range.changePct.toFixed(2)}% in view`; ch.style.color = up ? themes[mode].upText : themes[mode].downText; }
}, 250);

// ---- harness: only on /demo or ?harness=1, so the product view keeps its four controls ----
if (location.pathname.replace(/\/$/, '') === '/demo' || q.has('harness')) {
  $('harness').hidden = false;
  const frame = $('frame'); let sizeStep = 0;
  const note = $('harness-note');
  // Duplicates and out-of-order ticks are dropped on the server before any chart sees them, so the canvas stays unchanged by design.
  // To make the click visibly do something, report what the server's integrity log counted because of it.
  const counters: Array<[string, string]> = [['duplicates_dropped', 'duplicates dropped'], ['out_of_order', 'out-of-order'], ['late_patches', 'late patches'], ['reconnects', 'reconnects'], ['backfills', 'backfills'], ['missing_gap_count', 'missing gaps']];
  const integrity = async (): Promise<Record<string, number> | null> => {
    try { const r = await fetch(`/api/integrity?symbol=${encodeURIComponent(curSymbol)}&timeframe=${curTf}`); return r.ok ? await r.json() as Record<string, number> : null; } catch { return null; }
  };
  const fault = async (action: string): Promise<void> => {
    note.textContent = 'sending…'; note.classList.remove('bad');
    const before = await integrity();
    try {
      const r = await fetch('/api/debug/fault', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, symbol: curSymbol, timeframe: curTf }) });
      const j = await r.json().catch(() => null) as { detail?: string; error?: { message?: string } } | null;
      note.classList.toggle('bad', !r.ok);
      if (!r.ok) { note.textContent = j?.error?.message ?? `failed (${r.status})`; return; }
      note.textContent = j?.detail ?? 'done';
      await new Promise((res) => setTimeout(res, 800));
      const after = await integrity();
      if (before && after) {
        const d = counters.map(([k, label]) => [label, (after[k] ?? 0) - (before[k] ?? 0), after[k] ?? 0] as const).filter((x) => x[1] > 0).map(([label, n, tot]) => `+${n} ${label} (${tot} total)`);
        if (d.length) note.textContent = `${j?.detail ?? 'done'}. Server integrity log: ${d.join(', ')}`;
      }
    } catch { note.classList.add('bad'); note.textContent = 'could not reach the server'; }
  };
  $('harness').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button'); if (!b) return;
    if (b.dataset.api) { open(apiUrl(b.dataset.api, b.hasAttribute('data-q')), '_blank', 'noopener'); return; }
    switch (b.dataset.fault) {
      case 'drop': case 'duplicate': case 'out_of_order': case 'late_patch': case 'skip': case 'burst': void fault(b.dataset.fault); break;
      case 'tf': chart.setTimeframe(TIMEFRAMES[(TIMEFRAMES.indexOf(curTf) + 1) % TIMEFRAMES.length]); break;
      case 'resize': sizeStep = (sizeStep + 1) % 3; frame.style.width = ['100%', '70%', '45%'][sizeStep]; break;
      case 'mobile': { const on = frame.classList.toggle('mobile'); b.setAttribute('aria-pressed', String(on)); break; }
    }
  });
}

if (DEBUG && probe) {
  const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  void import('./debug').then((m) => m.mountDebug({ chart, probe, scratch: (el) => createChart(el, { symbol: curSymbol, timeframe: curTf, theme: themes[mode], feed: new ServerFeed({ url: wsUrl, httpBase: location.origin }), tzOffset: tz }) }));
}

// The canvas draws with Familjen Grotesk: repaint once the faces have arrived so the first frame does not stay in the fallback.
void Promise.all(['400 11.5px "Familjen Grotesk"', '500 12px "Familjen Grotesk"', '600 12px "Familjen Grotesk"'].map((f) => document.fonts.load(f))).then(() => chart.setTheme(themes[mode])).catch(() => { /* fallback face stays */ });

addEventListener('pagehide', () => chart.destroy(), { once: true });
