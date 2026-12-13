import type { Provenance } from './types';
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => (n < 10 ? '0' + n : '' + n);
/** tz offset in minutes for a timestamp (injected so core stays free of Intl/DOM; DST handled by the caller's function). */
export type TzOffset = (t: number) => number;
export const UTC: TzOffset = () => 0;

export type TimeFmt = 'HH:mm' | 'HH:mm:ss' | 'MMM d' | 'MMM' | 'yyyy' | 'd' | 'full';
export function formatTime(t: number, tz: TzOffset, fmt: TimeFmt): string {
  const d = new Date(t + tz(t) * 60_000);
  switch (fmt) {
    case 'HH:mm': return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
    case 'HH:mm:ss': return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`;
    case 'MMM d': return `${MON[d.getUTCMonth()]} ${d.getUTCDate()}`;
    case 'MMM': return MON[d.getUTCMonth()];
    case 'yyyy': return '' + d.getUTCFullYear();
    case 'd': return '' + d.getUTCDate();
    case 'full': return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
  }
}
export const isoTime = (t: number): string => new Date(t).toISOString();

/** Decimal places for a tick step (0.05 -> 2, 5 -> 0). */
export function decimalsForStep(step: number): number {
  if (!(step > 0) || !Number.isFinite(step)) return 2;
  return Math.min(8, Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)));
}
export const formatPrice = (v: number, decimals: number): string => v.toFixed(decimals);
export function formatPct(v: number, decimals = 2): string { return `${v > 0 ? '+' : ''}${v.toFixed(decimals)}%`; }

/** 2d 3h / 5h 30m / 45m / 30s. Two most significant units. */
export function formatDuration(ms: number): string {
  const s = Math.round(Math.abs(ms) / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d > 0) return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
  if (h > 0) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
}

/** One-line provenance summary for the hover legend, e.g. "live · 42 ticks 14:03:07-14:03:58 · 1 late · patched · reduced confidence". */
export function provenanceLine(p: Provenance, tz: TzOffset): string {
  const parts: string[] = [];
  if (p.ticks === 0) parts.push(p.source === 'history' ? 'history · REST candle, no live ticks' : `${p.source} · no live ticks`);
  else { const a = p.firstTick === null ? '' : formatTime(p.firstTick, tz, 'HH:mm:ss'), b = p.lastTick === null ? '' : formatTime(p.lastTick, tz, 'HH:mm:ss'); parts.push(`${p.source} · ${p.ticks} tick${p.ticks === 1 ? '' : 's'} ${a === b ? a : `${a}-${b}`}`); }
  if (p.lateTicks) parts.push(`${p.lateTicks} late`);
  if (p.duplicates) parts.push(`${p.duplicates} dup`);
  if (p.patched) parts.push('patched');
  if (p.backfilled && p.source !== 'backfill') parts.push('backfilled');
  if (p.confidence === 'reduced') parts.push('reduced confidence');
  return parts.join(' · ');
}
