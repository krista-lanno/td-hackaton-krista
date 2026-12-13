// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createChart } from './index';
import { MockFeed } from '../adapters/mock-feed';
import { FaultInjector } from '../adapters/fault-injector';
import { ServerFeed } from '../adapters/server-feed';
import type { Theme } from '../render/theme';
import theme from '../demo/theme.json';

/**
 * destroy() must leave nothing behind: no listener, rAF, timer, socket, observer or DOM node, and nothing may fire later.
 * We instrument the globals the library can touch and compare against a baseline taken before createChart().
 */
type Any = any; // eslint-disable-line
const T = (theme as unknown as { themes: { dark: Theme } }).themes.dark;

class Probe {
  timeouts = new Set<unknown>(); intervals = new Set<unknown>(); raf = new Set<number>(); listeners = new Map<string, string>(); sockets = new Set<unknown>(); observers = new Set<unknown>();
  fired = 0; private undo: Array<() => void> = []; private ids = new WeakMap<object, number>(); private n = 0;
  private id(o: object): number { let v = this.ids.get(o); if (!v) this.ids.set(o, (v = ++this.n)); return v; }
  install(): void {
    const g = globalThis as Any, patch = (o: Any, k: string, v: unknown) => { const prev = o[k]; o[k] = v; this.undo.push(() => { o[k] = prev; }); };
    const st = g.setTimeout, ct = g.clearTimeout, si = g.setInterval, ci = g.clearInterval, raf = g.requestAnimationFrame, caf = g.cancelAnimationFrame;
    patch(g, 'setTimeout', (fn: () => void, ms?: number, ...a: unknown[]) => { const h = st(() => { this.timeouts.delete(h); this.fired++; fn(...(a as [])); }, ms); this.timeouts.add(h); return h; });
    patch(g, 'clearTimeout', (h: unknown) => { this.timeouts.delete(h); ct(h); });
    patch(g, 'setInterval', (fn: () => void, ms?: number) => { const h = si(() => { this.fired++; fn(); }, ms); this.intervals.add(h); return h; });
    patch(g, 'clearInterval', (h: unknown) => { this.intervals.delete(h); ci(h); });
    patch(g, 'requestAnimationFrame', (fn: (t: number) => void) => { const h = raf((t: number) => { this.raf.delete(h); this.fired++; fn(t); }); this.raf.add(h); return h; });
    patch(g, 'cancelAnimationFrame', (h: number) => { this.raf.delete(h); caf(h); });
    // Elements, document, window and AbortSignal may each own their own addEventListener: patch every distinct owner.
    const ownerOf = (o: Any): Any => { let p = o; while (p && !Object.prototype.hasOwnProperty.call(p, 'addEventListener')) p = Object.getPrototypeOf(p); return p; };
    const owners = new Set<Any>([ownerOf(document.createElement('div')), ownerOf(document), ownerOf(g.window ?? g), ownerOf(new AbortController().signal), ownerOf(g.matchMedia('(min-width:1px)'))].filter(Boolean));
    const key = (t: object, type: string, l: unknown, o: unknown) => `${this.id(t)}|${type}|${this.id(l as object)}|${typeof o === 'boolean' ? o : !!(o as Any)?.capture}`;
    for (const ET of owners) {
      const add = ET.addEventListener, rem = ET.removeEventListener;
      patch(ET, 'addEventListener', function (this: Any, type: string, l: Any, o?: Any) {
        if (l) { const k = key(this, type, l, o); if (!probe.listeners.has(k)) { probe.listeners.set(k, `${(this as Any).constructor?.name ?? '?'}${(this as Any).nodeName ? '<' + (this as Any).nodeName + '>' : ''}.${type}`); const sig = o && typeof o === 'object' ? (o.signal as AbortSignal | undefined) : undefined; if (sig) { if (sig.aborted) probe.listeners.delete(k); else add.call(sig, 'abort', () => probe.listeners.delete(k), { once: true }); } } }
        return add.call(this, type, l, o);
      });
      patch(ET, 'removeEventListener', function (this: Any, type: string, l: Any, o?: Any) { if (l) probe.listeners.delete(key(this, type, l, o)); return rem.call(this, type, l, o); });
    }
    patch(g, 'ResizeObserver', class { constructor(_cb: unknown) { probe.observers.add(this); } observe() {} unobserve() {} disconnect() { probe.observers.delete(this); } });
    patch(g, 'WebSocket', class FakeWS extends g.EventTarget { static OPEN = 1; readyState = 0; onopen: Any = null; onmessage: Any = null; onclose: Any = null; onerror: Any = null; constructor(public url: string) { super(); probe.sockets.add(this); st(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen?.({}); } }, 0); }
      send() {} close() { this.readyState = 3; probe.sockets.delete(this); this.onclose?.({ code: 1000 }); } });
    patch(g.HTMLCanvasElement.prototype, 'getContext', () => ctxStub);
  }
  uninstall(): void { for (const u of this.undo.reverse()) u(); this.undo = []; }
  describe(): string[] { return [...this.listeners.values()]; }
  /** AbortSignal 'abort' listeners live on the signal object itself and die with it, so they are not counted. */
  snapshot() { return { timeouts: this.timeouts.size, intervals: this.intervals.size, raf: this.raf.size, listeners: [...this.listeners.values()].filter((d) => d !== 'AbortSignal.abort').length, sockets: this.sockets.size, observers: this.observers.size }; }
}
const ctxStub: Any = new Proxy({}, { get: (_t, p) => (p === 'measureText' ? (s: string) => ({ width: String(s).length * 6 }) : p === 'canvas' ? {} : () => ctxStub), set: () => true });
let probe: Probe;
const realSetTimeout = globalThis.setTimeout; // captured before the probe patches it, so waiting in a test is not counted as library activity
const sleep = (ms: number) => new Promise((r) => realSetTimeout(r, ms));

beforeEach(() => { probe = new Probe(); probe.install(); document.body.innerHTML = '<div id="c" style="width:600px;height:400px"></div>'; });
afterEach(() => { probe.uninstall(); });

describe('destroy() leaves nothing behind', () => {
  it('MockFeed chart: no listeners, rAF, timers, observers or DOM after destroy; nothing fires afterwards', async () => {
    const el = document.getElementById('c')!; const base = probe.snapshot();
    const chart = createChart(el, { symbol: 'SIM:X', timeframe: '1m', theme: T, feed: new MockFeed({ symbols: [{ symbol: 'SIM:X', start: 100, vol: 1 }] }), tickMs: 20 } as Any);
    await sleep(250);
    const during = probe.snapshot();
    expect(during.listeners).toBeGreaterThan(base.listeners); // proves the probe sees the chart's listeners
    expect(el.childElementCount).toBeGreaterThan(0);
    chart.setTimeframe('5m'); chart.setSymbol('SIM:X'); // exercise switches before tearing down
    chart.destroy();
    if (process.env.DEBUG_LISTENERS) console.log(probe.describe());
    expect(probe.snapshot()).toEqual(base);
    expect(el.childElementCount).toBe(0);
    const fired = probe.fired; await sleep(400);
    expect(probe.fired).toBe(fired); // no late tick, no late frame
    expect(probe.snapshot()).toEqual(base);
    expect(() => chart.destroy()).not.toThrow(); // idempotent
    expect(() => chart.push({ symbol: 'SIM:X', ts: 1, price: 1 })).not.toThrow(); // inert after destroy
  });

  it('destroy while a touch long-press is pending leaves no timer behind (regression)', async () => {
    const el = document.getElementById('c')!; const base = probe.snapshot();
    const chart = createChart(el, { symbol: 'SIM:X', timeframe: '1m', theme: T, feed: new MockFeed({ symbols: [{ symbol: 'SIM:X', start: 100, vol: 1 }] }) });
    await sleep(60);
    const cv = el.querySelectorAll('canvas'); const overlay = cv[cv.length - 1] as HTMLElement;
    const PE = (globalThis as Any).PointerEvent ?? (globalThis as Any).MouseEvent;
    const ev = new PE('pointerdown', { bubbles: true, clientX: 50, clientY: 50, button: 0 }); Object.defineProperty(ev, 'pointerType', { value: 'touch' }); Object.defineProperty(ev, 'pointerId', { value: 7 });
    const armed = probe.snapshot().timeouts; overlay.dispatchEvent(ev);
    expect(probe.snapshot().timeouts).toBeGreaterThan(armed); // the 450 ms long-press timer is armed
    chart.destroy();
    expect(probe.snapshot()).toEqual(base);
    const fired = probe.fired; await sleep(600); expect(probe.fired).toBe(fired); // it must not fire after destroy
  });

  it('destroy right after create (connect() still pending) does not start a ticker later', async () => {
    const base = probe.snapshot();
    const chart = createChart(document.getElementById('c')!, { symbol: 'SIM:X', timeframe: '1m', theme: T, feed: new MockFeed({ symbols: [{ symbol: 'SIM:X', start: 100, vol: 1 }] }) });
    chart.destroy(); await sleep(100);
    expect(probe.snapshot()).toEqual(base);
  });

  it('FaultInjector + ServerFeed: closes the socket and cancels every injected timer', async () => {
    const base = probe.snapshot();
    const inj = new FaultInjector(new ServerFeed({ url: 'ws://localhost/ws', httpBase: 'http://localhost', fetchImpl: (async () => new Response(JSON.stringify({ bars: [] }), { status: 200 })) as Any }));
    const chart = createChart(document.getElementById('c')!, { symbol: 'SIM:X', timeframe: '1m', theme: T, feed: inj });
    await sleep(60); expect(probe.sockets.size).toBe(1);
    inj.dropConnection(5000); inj.skipInterval(5000); inj.burst(50, 3);
    chart.destroy();
    expect(probe.sockets.size).toBe(0);
    expect(probe.snapshot()).toEqual(base);
    await sleep(300); expect(probe.snapshot()).toEqual(base); // a reconnect backoff timer would show up here
  });

  it('many create/destroy cycles do not accumulate anything', async () => {
    const base = probe.snapshot();
    for (let i = 0; i < 25; i++) { const c = createChart(document.getElementById('c')!, { symbol: 'SIM:X', timeframe: '1m', theme: T, feed: new MockFeed({ symbols: [{ symbol: 'SIM:X', start: 100, vol: 1 }] }) }); await sleep(5); c.destroy(); }
    await sleep(50);
    expect(probe.snapshot()).toEqual(base);
    expect(document.getElementById('c')!.childElementCount).toBe(0);
  });
});
