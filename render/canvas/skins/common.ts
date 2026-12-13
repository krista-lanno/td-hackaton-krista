import { formatTime, type TzOffset } from '../../../core/format';
import type { C } from './skin';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const ls = (c: C, px: number): void => { (c as unknown as { letterSpacing: string }).letterSpacing = `${px}px`; };
export const tw = (c: C, s: string): number => c.measureText(s).width;
export function tx(c: C, s: string, x: number, y: number, color: string, align: CanvasTextAlign = 'left'): void { c.fillStyle = color; c.textAlign = align; c.fillText(s, x, y); }
/** Text with a background-coloured outline so it stays readable on top of candles. */
export function halo(c: C, s: string, x: number, y: number, bg: string, fg: string, lw = 4): void { c.lineJoin = 'round'; c.lineWidth = lw; c.strokeStyle = bg; c.textAlign = 'left'; c.strokeText(s, x, y); c.fillStyle = fg; c.fillText(s, x, y); }
export function arrow(c: C, cx: number, cy: number, r: number, up: boolean, color: string): void {
  c.fillStyle = color; c.beginPath();
  if (up) { c.moveTo(cx, cy - r); c.lineTo(cx + r, cy + r * 0.8); c.lineTo(cx - r, cy + r * 0.8); } else { c.moveTo(cx, cy + r); c.lineTo(cx + r, cy - r * 0.8); c.lineTo(cx - r, cy - r * 0.8); }
  c.closePath(); c.fill();
}
export function dot(c: C, x: number, y: number, color: string, r = 3): void { c.fillStyle = color; c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill(); }
export function rrect(c: C, x: number, y: number, w: number, h: number, r: number): void { c.beginPath(); c.roundRect(x, y, w, h, r); }
export function hatch(c: C, x0: number, ww: number, h: number, step: number, color: string): void {
  c.save(); c.beginPath(); c.rect(x0, 0, ww, h); c.clip(); c.strokeStyle = color; c.lineWidth = 1; c.beginPath();
  for (let k = -h; k < ww + h; k += step) { c.moveTo(x0 + k, h); c.lineTo(x0 + k + h, 0); }
  c.stroke(); c.restore();
}
export function longDate(t: number, tz: TzOffset): string { const d = new Date(t + tz(t) * 60_000); return `${DOW[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`; }
export function stamp(t: number, tz: TzOffset, tfMs: number, sec = false): string { return tfMs >= 86_400_000 ? longDate(t, tz) : `${longDate(t, tz)}  ${formatTime(t, tz, sec ? 'HH:mm:ss' : 'HH:mm')}`; }
export function crossTime(t: number, tz: TzOffset, tfMs: number): string { const s = formatTime(t, tz, 'full'); return tfMs >= 86_400_000 ? s.slice(0, 10) : s; }
