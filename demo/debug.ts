/** "Prove it" panel, shown only with ?debug. Everything here is measured live from the running chart; nothing is estimated. */
import type { Chart, Perf } from '../api/index';
import { heapMB, type Counts, type Probe } from './probe';

export interface DebugOptions { chart: Chart; probe: Probe; /** Builds a throw-away chart (with its own server feed) inside the given element. */ scratch: (el: HTMLElement) => Chart }

const fmt = (v: number | null, d = 1): string => (v === null ? 'n/a' : v.toFixed(d));
const KEYS: Array<[keyof Counts, string]> = [['timeouts', 'timeouts'], ['intervals', 'intervals'], ['raf', 'rAF pending'], ['listeners', 'listeners'], ['sockets', 'sockets'], ['observers', 'observers']];

export function mountDebug(o: DebugOptions): () => void {
  const { chart, probe } = o, real = probe.real;
  const root = document.createElement('aside'); root.className = 'prove'; root.setAttribute('aria-label', 'Prove it: live measurements');
  root.innerHTML = `<h2>Prove it <button type="button" class="prove-min" aria-label="Collapse panel" aria-expanded="true">–</button></h2>
<div class="prove-body">
<section><h3>Render loop</h3><dl id="p-loop"></dl><p class="prove-note">The loop only wakes when something changed. A display frame the chart did not paint costs nothing.</p></section>
<section><h3>Resources alive now (whole page)</h3><dl id="p-res"></dl></section>
<section><h3>Mount / destroy</h3><button type="button" id="p-stress" class="prove-btn">Mount / destroy x50</button><div id="p-result" role="status" aria-live="polite"></div></section>
</div>`;
  (document.querySelector('.app') ?? document.body).append(root); // in the page flow, so it can never sit on top of the controls
  if (matchMedia('(max-width: 800px)').matches) { root.classList.add('collapsed'); }
  const $ = (id: string) => root.querySelector<HTMLElement>('#' + id)!;
  const row = (k: string, v: string, cls = '') => `<div class="${cls}"><dt>${k}</dt><dd>${v}</dd></div>`;

  // ---- live loop sampling: display frames come from our own (unpatched) rAF, so they are the real refresh rate ----
  let displayFrames = 0, alive = true, rafId = 0; const tick = () => { if (!alive) return; displayFrames++; rafId = real.raf(tick); }; rafId = real.raf(tick);
  let last: { t: number; d: number; p: Perf } = { t: performance.now(), d: 0, p: chart.getPerf(true) };
  const sample = (): void => {
    const now = performance.now(), p = chart.getPerf(true), dt = (now - last.t) / 1000; if (dt <= 0) return;
    const disp = (displayFrames - last.d) / dt, drawn = (p.frames - last.p.frames) / dt, wake = (p.wakeups - last.p.wakeups) / dt, draws = p.frames - last.p.frames;
    const skipped = Math.max(0, disp - drawn), idle = disp > 0 ? (skipped / disp) * 100 : 0;
    const avg = draws > 0 ? (p.drawMsTotal - last.p.drawMsTotal) / draws : 0;
    $('p-loop').innerHTML = row('display frames/s', fmt(disp, 0)) + row('chart drew/s', fmt(drawn, 1)) + row('skipped/s', fmt(skipped, 1), 'strong') + row('idle', `${fmt(idle, 0)}%`) + row('woke/s', fmt(wake, 1))
      + row('bars in last draw', String(p.barsLast)) + row('draw ms avg / max', `${fmt(avg, 2)} / ${fmt(p.drawMsMax, 2)}`) + row('JS heap (hint)', heapMB() === null ? 'n/a (Chromium only)' : `${fmt(heapMB(), 1)} MB`);
    const c = probe.counts(); $('p-res').innerHTML = KEYS.map(([k, label]) => row(label, String(c[k]))).join('');
    last = { t: now, d: displayFrames, p };
  };
  const timer = real.setInterval(sample, 500); sample();

  // ---- mount/destroy x50 ----
  const sleep = (ms: number) => new Promise<void>((r) => real.setTimeout(r, ms));
  const frames = (n: number) => new Promise<void>((r) => { let i = 0; const f = () => (++i >= n ? r() : real.raf(f)); real.raf(f); });
  // Heap numbers: performance.measureUserAgentSpecificMemory() is exact and GC-backed, but only exists on a cross-origin-isolated page (the server isolates ?debug pages).
  // performance.memory is only a hint: it counts garbage that has not been swept yet, so it must not decide a verdict.
  type Mem = { measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }> };
  const exactMem = (): boolean => !!(globalThis.crossOriginIsolated && (performance as unknown as Mem).measureUserAgentSpecificMemory);
  const mem = async (): Promise<number | null> => { if (exactMem()) { try { return (await (performance as unknown as Mem).measureUserAgentSpecificMemory!()).bytes / 1048576; } catch { /* fall through */ } } return heapMB(); };
  const gc = async (): Promise<void> => { const g = (globalThis as unknown as { gc?: () => void }).gc; if (!g) return; g(); await sleep(80); g(); await sleep(80); };
  let running = false;
  const stress = async (): Promise<void> => {
    if (running) return; running = true; const btn = $('p-stress') as HTMLButtonElement; btn.disabled = true; const out = $('p-result'); const N = 50;
    const exact = exactMem(); let collected = 0; const gone = new Set<number>(); const registry = new FinalizationRegistry<number>((i) => { collected++; gone.add(i); });
    try {
      const host = document.createElement('div'); host.style.cssText = 'position:fixed;left:-9999px;top:0;width:640px;height:360px;visibility:hidden'; host.setAttribute('aria-hidden', 'true'); document.body.append(host);
      await sleep(200); await gc();
      const before = probe.counts(), marks: Array<{ at: number; mb: number | null }> = [], t0 = performance.now();
      const mark = async (at: number) => { out.textContent = `cycle ${at} / ${N}, measuring memory...`; await gc(); marks.push({ at, mb: await mem() }); };
      // One cycle per helper call: the chart reference lives only inside it, so nothing in this (long-lived) async frame can pin the last chart and fake a leak.
      const cycle = async (i: number): Promise<void> => {
        const el = document.createElement('div'); el.style.cssText = 'width:640px;height:360px'; host.append(el);
        const c = o.scratch(el); registry.register(c, i); await frames(2); await sleep(25 + (i % 3) * 15); // varied dwell, so some charts die mid-load and some after the first draw
        if (i % 2) c.setTimeframe('5m'); await frames(1);
        c.destroy(); el.remove();
      };
      for (let i = 0; i < N; i++) { await cycle(i); out.textContent = `cycle ${i + 1} / ${N}`; if (i + 1 === 10) await mark(10); }
      host.remove(); await sleep(500); await mark(N); await sleep(300);
      const after = probe.counts(), ms = performance.now() - t0, diff = KEYS.map(([k, label]) => ({ label, before: before[k], after: after[k], d: after[k] - before[k] }));
      const zero = diff.every((x) => x.d === 0), forced = exact || !!(globalThis as unknown as { gc?: unknown }).gc;
      const retained = forced ? N - collected : null; // charts the garbage collector could not free: a leak if > 0
      const m10 = marks.find((m) => m.at === 10)?.mb ?? null, mEnd = marks[marks.length - 1].mb, growth = exact && m10 !== null && mEnd !== null ? mEnd - m10 : null;
      const flat = growth === null ? null : growth < Math.max(0.5, (m10 as number) * 0.05);
      const ok = zero && (retained === null || retained === 0) && flat !== false;
      const memLine = marks.filter((m) => m.mb !== null).map((m) => `${m.mb!.toFixed(1)}`).join(' · ');
      out.innerHTML = `<div class="prove-verdict ${ok ? 'pass' : 'fail'}">${ok ? 'PASS' : 'FAIL'}: ${N} charts mounted and destroyed in ${(ms / 1000).toFixed(1)} s</div><dl>${diff.map((x) => row(x.label, `${x.before} → ${x.after} (${x.d >= 0 ? '+' : ''}${x.d})`, x.d === 0 ? '' : 'bad')).join('')}${row('charts garbage-collected', retained === null ? `${collected} / ${N} so far (browser collects lazily)` : `${N - retained} / ${N}`, retained ? 'bad' : '')}${row(exact ? 'memory at 10 and 50 cycles' : 'JS heap at 10 and 50 (hint)', memLine ? memLine + ' MB' : 'n/a')}${row('memory, last 40 cycles', growth === null ? 'exact numbers need the ?debug page isolation' : `${growth >= 0 ? '+' : ''}${growth.toFixed(2)} MB, ${flat ? 'flat' : 'growing'}`)}</dl>`;
      out.scrollIntoView({ block: 'nearest' });
      (window as unknown as { __proveResult?: unknown }).__proveResult = { zero, ok, retained, flat, exact, diff, marks, ms, missing: Array.from({ length: N }, (_, i) => i).filter((i) => !gone.has(i)) };
    } catch (e) { out.textContent = `error: ${(e as Error).message}`; } finally { btn.disabled = false; running = false; }
  };
  $('p-stress').addEventListener('click', () => void stress());
  const min = root.querySelector<HTMLButtonElement>('.prove-min')!; min.addEventListener('click', () => { const c = root.classList.toggle('collapsed'); min.setAttribute('aria-expanded', String(!c)); min.textContent = c ? '+' : '–'; min.setAttribute('aria-label', c ? 'Expand panel' : 'Collapse panel'); });
  if (root.classList.contains('collapsed')) { min.textContent = '+'; min.setAttribute('aria-expanded', 'false'); min.setAttribute('aria-label', 'Expand panel'); }
  (window as unknown as { __chart?: Chart; __probe?: Probe; __stress?: () => Promise<void> }).__chart = chart; (window as unknown as { __probe?: Probe }).__probe = probe; (window as unknown as { __proveStop?: () => void }).__proveStop = () => real.clearInterval(timer); // benchmarks stop the sampler so it does not reset the max (window as unknown as { __stress?: () => Promise<void> }).__stress = stress;
  return () => { alive = false; real.caf(rafId); real.clearInterval(timer); root.remove(); };
}
