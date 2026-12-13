/**
 * Immutable view state: every function returns a new object. Index space: bar i centre is at (i + 0.5 - rightEdge) * spacing + plotW.
 * rightEdge = len + rightOffset while following live, so the newest bar sits `rightOffset` bars from the right edge.
 */
export interface ViewState { barSpacing: number; rightEdge: number; followLive: boolean }
export interface ViewLimits { minSpacing: number; maxSpacing: number; rightOffset: number }
export const DEFAULT_LIMITS: ViewLimits = { minSpacing: 0.02, maxSpacing: 60, rightOffset: 4 };
export const DEFAULT_SPACING = 8;

const clampN = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export function initView(len: number, lim: ViewLimits = DEFAULT_LIMITS): ViewState {
  return { barSpacing: DEFAULT_SPACING, rightEdge: len + lim.rightOffset, followLive: true };
}
/** Keeps rightEdge inside [few bars, live edge] and recomputes followLive. */
export function clampView(v: ViewState, len: number, plotW: number, lim: ViewLimits = DEFAULT_LIMITS): ViewState {
  const spacing = clampN(v.barSpacing, lim.minSpacing, lim.maxSpacing);
  const live = len + lim.rightOffset;
  const minRight = Math.min(live, Math.max(2, (plotW / spacing) * 0.25));
  const rightEdge = clampN(v.rightEdge, minRight, live);
  return { barSpacing: spacing, rightEdge, followLive: rightEdge >= live - 1e-6 };
}
export function panPx(v: ViewState, dxPx: number, len: number, plotW: number, lim?: ViewLimits): ViewState {
  return clampView({ ...v, rightEdge: v.rightEdge - dxPx / v.barSpacing }, len, plotW, lim);
}
export function panBars(v: ViewState, bars: number, len: number, plotW: number, lim?: ViewLimits): ViewState {
  return clampView({ ...v, rightEdge: v.rightEdge + bars }, len, plotW, lim);
}
/** Zoom keeping the bar under anchorX fixed. While following live the anchor is the right edge (newest bar stays put). */
export function zoomAt(v: ViewState, factor: number, anchorX: number, len: number, plotW: number, lim: ViewLimits = DEFAULT_LIMITS): ViewState {
  const spacing = clampN(v.barSpacing * factor, lim.minSpacing, lim.maxSpacing);
  if (v.followLive) return clampView({ ...v, barSpacing: spacing, rightEdge: len + lim.rightOffset }, len, plotW, lim);
  const idx = (anchorX - plotW) / v.barSpacing + v.rightEdge - 0.5;
  return clampView({ ...v, barSpacing: spacing, rightEdge: idx + 0.5 - (anchorX - plotW) / spacing }, len, plotW, lim);
}
/** Call after data length changed (append/history). Follows live, otherwise leaves the view where it is. */
export function onDataChanged(v: ViewState, len: number, plotW: number, lim: ViewLimits = DEFAULT_LIMITS): ViewState {
  return v.followLive ? { ...v, rightEdge: len + lim.rightOffset } : clampView(v, len, plotW, lim);
}
/** A bar was inserted (delta > 0) or trimmed (delta < 0) at `at`: keep the same bars on screen. No-op while following live. */
export function shiftIndexes(v: ViewState, at: number, delta: number, len: number, plotW: number, lim?: ViewLimits): ViewState {
  if (v.followLive || at > v.rightEdge) return v;
  return clampView({ ...v, rightEdge: v.rightEdge + delta }, len, plotW, lim);
}
export const jumpToLive = (v: ViewState, len: number, lim: ViewLimits = DEFAULT_LIMITS): ViewState => ({ ...v, rightEdge: len + lim.rightOffset, followLive: true });
export const resetView = (len: number, lim: ViewLimits = DEFAULT_LIMITS): ViewState => initView(len, lim);
/** Resize keeps the right edge anchored: the same newest/anchored bar stays at the right, more or fewer bars appear on the left. */
export const resizeView = (v: ViewState, len: number, plotW: number, lim?: ViewLimits): ViewState => clampView(v, len, plotW, lim);
/** After a timeframe switch: follow live if we were, otherwise keep the time at the right edge (rightIdx computed by caller via indexAtTime). */
export function retargetView(prev: ViewState, newRightIdx: number, len: number, plotW: number, lim: ViewLimits = DEFAULT_LIMITS): ViewState {
  if (prev.followLive) return initView(len, lim);
  return clampView({ barSpacing: DEFAULT_SPACING, rightEdge: newRightIdx + 0.5, followLive: false }, len, plotW, lim);
}
