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
      + row('bars in last draw', String(p.barsLast)) + row('draw ms avg / max', `${fmt(avg, 2)} / ${fmt(p.drawMsMax, 2)}`) + row('JS heap', heapMB() === null ? 'n/a (Chromium only)' : `${fmt(heapMB(), 1)} MB`);
    const c = probe.counts(); $('p-res').innerHTML = KEYS.map(([k, label]) => row(label, String(c[k]))).join('');
    last = { t: now, d: displayFrames, p };
  };
  const timer = real.setInterval(sample, 500); sample();

  // ---- mount/destroy x50 ----
  const sleep = (ms: number) => new Promise<void>((r) => real.setTimeout(r, ms));
  const frames = (n: number) => new Promise<void>((r) => { let i = 0; const f = () => (++i >= n ? r() : real.raf(f)); real.raf(f); });
  // Blink's wrappers need a second pass to go after V8's first, so collect twice with a pause; without exposed gc the heap numbers are only indicative.
  const gc = async (): Promise<void> => { const g = (globalThis as unknown as { gc?: () => void }).gc; if (!g) return; g(); await sleep(80); g(); await sleep(80); };
  let running = false;
  const stress = async (): Promise<void> => {
    if (running) return; running = true; const btn = $('p-stress') as HTMLButtonElement; btn.disabled = true; const out = $('p-result'); const N = 50, BATCH = 10;
    try {
      const host = document.createElement('div'); host.style.cssText = 'position:fixed;left:-9999px;top:0;width:640px;height:360px;visibility:hidden'; host.setAttribute('aria-hidden', 'true'); document.body.append(host);
      await sleep(200); await gc();
      const before = probe.counts(), heaps: Array<number | null> = [heapMB()], t0 = performance.now();
      for (let i = 0; i < N; i++) {
        const el = document.createElement('div'); el.style.cssText = 'width:640px;height:360px'; host.append(el);
        const c = o.scratch(el); await frames(2); await sleep(25 + (i % 3) * 15); // varied dwell, so some charts die mid-load and some after the first draw
        if (i % 2) c.setTimeframe('5m'); await frames(1);
        c.destroy(); el.remove();
        out.textContent = `cycle ${i + 1} / ${N}`;
        if ((i + 1) % BATCH === 0) { await sleep(150); await gc(); heaps.push(heapMB()); }
      }
      host.remove(); await sleep(500); await gc();
      const after = probe.counts(), ms = performance.now() - t0, diff = KEYS.map(([k, label]) => ({ label, before: before[k], after: after[k], d: after[k] - before[k] }));
      const zero = diff.every((x) => x.d === 0);
      const hs = heaps.filter((h): h is number => h !== null), growth = hs.length >= 4 ? hs[hs.length - 1] - hs[hs.length - 3] : null; // the last 20 cycles: the first ones are JIT and cache warm-up, a leak would keep climbing
      const stable = growth === null ? null : growth < Math.max(0.5, hs[hs.length - 3] * 0.05);
      out.innerHTML = `<div class="prove-verdict ${zero && stable !== false ? 'pass' : 'fail'}">${zero ? 'PASS' : 'FAIL'}: ${N} charts mounted and destroyed in ${(ms / 1000).toFixed(1)} s</div><dl>${diff.map((x) => row(x.label, `${x.before} → ${x.after} (${x.d >= 0 ? '+' : ''}${x.d})`, x.d === 0 ? '' : 'bad')).join('')}${row('heap /10 cycles', hs.length ? hs.map((h) => h.toFixed(1)).join(' · ') + ' MB' : 'n/a')}${row('heap, last 20 cycles', stable === null ? 'n/a' : `${growth! >= 0 ? '+' : ''}${growth!.toFixed(2)} MB, ${stable ? 'flat' : 'growing'}${(globalThis as unknown as { gc?: unknown }).gc ? '' : ' (no forced GC: run Chrome with --js-flags=--expose-gc for exact)'}`)}</dl>`;
      out.scrollIntoView({ block: 'nearest' });
      (window as unknown as { __proveResult?: unknown }).__proveResult = { zero, stable, diff, heaps, ms };
    } catch (e) { out.textContent = `error: ${(e as Error).message}`; } finally { btn.disabled = false; running = false; }
  };
  $('p-stress').addEventListener('click', () => void stress());
  const min = root.querySelector<HTMLButtonElement>('.prove-min')!; min.addEventListener('click', () => { const c = root.classList.toggle('collapsed'); min.setAttribute('aria-expanded', String(!c)); min.textContent = c ? '+' : '–'; min.setAttribute('aria-label', c ? 'Expand panel' : 'Collapse panel'); });
  if (root.classList.contains('collapsed')) { min.textContent = '+'; min.setAttribute('aria-expanded', 'false'); min.setAttribute('aria-label', 'Expand panel'); }
  (window as unknown as { __chart?: Chart; __probe?: Probe; __stress?: () => Promise<void> }).__chart = chart; (window as unknown as { __probe?: Probe }).__probe = probe; (window as unknown as { __proveStop?: () => void }).__proveStop = () => real.clearInterval(timer); // benchmarks stop the sampler so it does not reset the max (window as unknown as { __stress?: () => Promise<void> }).__stress = stress;
  return () => { alive = false; real.caf(rafId); real.clearInterval(timer); root.remove(); };
}
