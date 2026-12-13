/**
 * Browser-side resource probe for the ?debug panel. It wraps the handful of globals a chart can leave something behind in
 * (timers, rAF, event listeners, WebSocket, ResizeObserver) and counts what is currently alive. The same idea as the
 * destroy() unit test (api/destroy.test.ts), but running in a real browser against the real server.
 * Install it BEFORE the chart is created, or the chart's own resources are not seen.
 */
export interface Counts { timeouts: number; intervals: number; raf: number; listeners: number; sockets: number; observers: number }
type Any = any; // eslint-disable-line

export class Probe {
  private timeouts = new Set<unknown>(); private intervals = new Set<unknown>(); private raf = new Set<number>();
  private listeners = new Map<string, string>(); private sockets = new Set<unknown>(); private observers = new Set<unknown>();
  private ids = new WeakMap<object, number>(); private n = 0;
  /** The untouched browser functions, for the panel's own sampling so it never shows up in the numbers. */
  readonly real = { setTimeout: globalThis.setTimeout.bind(globalThis), setInterval: globalThis.setInterval.bind(globalThis), clearInterval: globalThis.clearInterval.bind(globalThis), raf: globalThis.requestAnimationFrame.bind(globalThis), caf: globalThis.cancelAnimationFrame.bind(globalThis) };
  installed = false;
  private id(o: object): number { let v = this.ids.get(o); if (!v) this.ids.set(o, (v = ++this.n)); return v; }

  install(): this {
    if (this.installed) return this; this.installed = true;
    const g = globalThis as Any, me = this, r = this.real, ET = EventTarget.prototype as Any;
    const st = g.setTimeout.bind(g), ct = g.clearTimeout.bind(g), ci = g.clearInterval.bind(g), caf = g.cancelAnimationFrame.bind(g);
    g.setTimeout = (fn: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) => { const h = st(() => { me.timeouts.delete(h); fn(...a); }, ms); me.timeouts.add(h); return h; };
    g.clearTimeout = (h: unknown) => { me.timeouts.delete(h); ct(h); };
    g.setInterval = (fn: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) => { const h = r.setInterval(fn, ms, ...a); me.intervals.add(h); return h; };
    g.clearInterval = (h: unknown) => { me.intervals.delete(h); ci(h); };
    g.requestAnimationFrame = (fn: (t: number) => void) => { const h = r.raf((t) => { me.raf.delete(h); fn(t); }); me.raf.add(h); return h; };
    g.cancelAnimationFrame = (h: number) => { me.raf.delete(h); caf(h); };
    const add = ET.addEventListener, rem = ET.removeEventListener;
    const key = (t: object | undefined, type: string, l: unknown, o: unknown) => `${me.id((t ?? g) as object)}|${type}|${me.id(l as object)}|${typeof o === 'boolean' ? o : !!(o as Any)?.capture}`;
    ET.addEventListener = function (this: Any, type: string, l: Any, o?: Any) {
      if (l && (typeof l === 'function' || typeof l === 'object')) {
        const k = key(this, type, l, o);
        if (!me.listeners.has(k)) {
          const tg: Any = this ?? g; me.listeners.set(k, `${tg.constructor?.name ?? '?'}${tg.nodeName ? '<' + tg.nodeName + '>' : ''}.${type}`);
          const sig = o && typeof o === 'object' ? (o.signal as AbortSignal | undefined) : undefined;
          if (sig) { if (sig.aborted) me.listeners.delete(k); else add.call(sig, 'abort', () => me.listeners.delete(k), { once: true }); }
          if (o && typeof o === 'object' && o.once) { const t = tg; const done = () => { me.listeners.delete(k); rem.call(t, type, done); }; add.call(t, type, done, { once: true }); }
        }
      }
      return add.call(this, type, l, o);
    };
    ET.removeEventListener = function (this: Any, type: string, l: Any, o?: Any) { if (l) me.listeners.delete(key(this, type, l, o)); return rem.call(this, type, l, o); };
    const WS = g.WebSocket; if (WS) {
      g.WebSocket = class extends WS { constructor(...a: unknown[]) { super(...(a as [string])); me.sockets.add(this); add.call(this, 'close', () => me.sockets.delete(this)); } };
    }
    const RO = g.ResizeObserver; if (RO) {
      g.ResizeObserver = class extends RO { constructor(cb: unknown) { super(cb); me.observers.add(this); } disconnect() { me.observers.delete(this); super.disconnect(); } };
    }
    return this;
  }
  counts(): Counts {
    // AbortSignal 'abort' bookkeeping listeners are added through the untouched `add`, so everything in the map is a real subscription.
    return { timeouts: this.timeouts.size, intervals: this.intervals.size, raf: this.raf.size, listeners: this.listeners.size, sockets: this.sockets.size, observers: this.observers.size };
  }
  /** Names of the live listeners, for a leak report. */
  listenerNames(): string[] { return [...this.listeners.values()]; }
}
export const heapMB = (): number | null => { const m = (performance as Any).memory; return m ? m.usedJSHeapSize / 1048576 : null; };
