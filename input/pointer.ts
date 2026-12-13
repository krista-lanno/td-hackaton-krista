/**
 * Pointer Events only (mouse, touch, pen). Every listener is registered with one AbortSignal, so destroy() is a single abort().
 * Gestures: hover = crosshair, drag = pan, shift+drag = measure, wheel = zoom (shift or horizontal wheel = pan), pinch = zoom,
 * touch long-press = crosshair, long-press then drag = measure, double click / double tap = reset view.
 */
export interface InputHandlers {
  hover(x: number, y: number): void;
  leave(): void;
  panBy(dx: number): void;
  zoomBy(factor: number, x: number): void;
  measureStart(x: number, y: number): void;
  measureMove(x: number, y: number): void;
  measureEnd(): void;
  longPress(x: number, y: number): void;
  reset(): void;
  key(e: KeyboardEvent): boolean;
  focusChange(focused: boolean, byKeyboard: boolean): void;
}
interface P { x: number; y: number; type: string }
const LONG_MS = 450, MOVE_TOL = 8, DTAP_MS = 320;

export function attachInput(el: HTMLElement, h: InputHandlers, signal: AbortSignal): void {
  const ptrs = new Map<number, P>();
  let mode: 'idle' | 'pan' | 'measure' | 'touchCross' | 'pinch' = 'idle';
  let last = { x: 0, y: 0 }, start = { x: 0, y: 0 }, pinchDist = 0, pinchMid = { x: 0, y: 0 };
  let timer: ReturnType<typeof setTimeout> | null = null, lastTap = { t: 0, x: 0, y: 0 }, usedPointer = false, moved = false;
  const clearTimer = () => { if (timer !== null) { clearTimeout(timer); timer = null; } };
  signal.addEventListener('abort', clearTimer, { once: true }); // destroy() during a touch long-press must not leave the 450 ms timer behind
  const pos = (e: PointerEvent) => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, passive = true) => el.addEventListener(type, fn as EventListener, { signal, passive });

  on('pointerdown', (e) => {
    usedPointer = true; if (e.pointerType === 'mouse' && e.button !== 0) return;
    const p = pos(e); ptrs.set(e.pointerId, { ...p, type: e.pointerType }); try { el.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    last = start = p; moved = false;
    if (ptrs.size === 2) { clearTimer(); mode = 'pinch'; const [a, b] = [...ptrs.values()]; pinchDist = Math.hypot(a.x - b.x, a.y - b.y); pinchMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; return; }
    if (e.pointerType === 'mouse') { if (e.shiftKey) { mode = 'measure'; h.measureStart(p.x, p.y); } else mode = 'pan'; return; }
    mode = 'pan';
    clearTimer(); timer = setTimeout(() => { timer = null; if (ptrs.size === 1 && !moved) { mode = 'touchCross'; h.longPress(start.x, start.y); if (navigator.vibrate) { try { navigator.vibrate(10); } catch { /* ignore */ } } } }, LONG_MS);
  });

  on('pointermove', (e) => {
    const p = pos(e), rec = ptrs.get(e.pointerId);
    if (!rec) { if (e.pointerType === 'mouse') h.hover(p.x, p.y); return; }
    rec.x = p.x; rec.y = p.y;
    if (Math.hypot(p.x - start.x, p.y - start.y) > MOVE_TOL) moved = true;
    if (mode === 'pinch' && ptrs.size === 2) {
      const [a, b] = [...ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y), mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (pinchDist > 0 && d > 0) h.zoomBy(d / pinchDist, mid.x);
      h.panBy(mid.x - pinchMid.x); pinchDist = d; pinchMid = mid; return;
    }
    if (mode === 'pan') {
      if (rec.type !== 'mouse' && !moved) return;
      clearTimer(); h.panBy(p.x - last.x); if (rec.type === 'mouse') h.hover(p.x, p.y);
    } else if (mode === 'measure') h.measureMove(p.x, p.y);
    else if (mode === 'touchCross') { if (moved && Math.hypot(p.x - start.x, p.y - start.y) > MOVE_TOL) { h.measureStart(start.x, start.y); mode = 'measure'; } h.hover(p.x, p.y); if (mode === 'measure') h.measureMove(p.x, p.y); }
    last = p;
  });

  const up = (e: PointerEvent) => {
    const rec = ptrs.get(e.pointerId); if (!rec) return;
    ptrs.delete(e.pointerId); clearTimer();
    try { el.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    if (mode === 'measure') h.measureEnd();
    if (rec.type !== 'mouse' && mode === 'pan' && !moved) { // tap: double tap resets
      const now = performance.now();
      if (now - lastTap.t < DTAP_MS && Math.hypot(rec.x - lastTap.x, rec.y - lastTap.y) < 24) { h.reset(); lastTap = { t: 0, x: 0, y: 0 }; } else lastTap = { t: now, x: rec.x, y: rec.y };
    }
    if (ptrs.size === 0) { mode = 'idle'; if (rec.type !== 'mouse' && mode === 'idle') { /* keep touch crosshair until next touch */ } }
    else if (ptrs.size === 1) { mode = 'pan'; const r = [...ptrs.values()][0]; last = { x: r.x, y: r.y }; moved = true; }
  };
  on('pointerup', up); on('pointercancel', up);
  on('pointerleave', (e) => { if (e.pointerType === 'mouse' && ptrs.size === 0) h.leave(); });
  on('dblclick', () => h.reset());
  on('contextmenu', (e) => e.preventDefault(), false);
  on('wheel', (e) => {
    e.preventDefault(); const r = el.getBoundingClientRect(), x = e.clientX - r.left, k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) h.panBy(-(e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX) * k);
    else h.zoomBy(Math.exp(-e.deltaY * k * (e.ctrlKey ? 0.01 : 0.0015)), x);
  }, false);
  on('keydown', (e) => { if (h.key(e)) e.preventDefault(); }, false);
  on('focus', () => h.focusChange(true, !usedPointer));
  on('blur', () => { usedPointer = false; h.focusChange(false, false); });
}
