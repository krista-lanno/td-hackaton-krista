import { indexAtX, timeAtIndex, xOfIndex, type TimeScaleParams } from './time-scale';
import { priceToY, yToPrice, type PriceScale } from './price-scale';
import type { TimeSource } from './sources';

export interface Crosshair { active: boolean; x: number; y: number; index: number; time: number; price: number; inData: boolean }
export const NO_CROSSHAIR: Crosshair = { active: false, x: 0, y: 0, index: -1, time: 0, price: 0, inData: false };

/** Pointer position (plot px) -> crosshair. X snaps to the nearest bar centre, Y is free. */
export function crosshairAt(px: number, py: number, tp: TimeScaleParams, ps: PriceScale, s: TimeSource): Crosshair {
  if (px < 0 || px > tp.plotW || py < ps.top || py > ps.top + ps.height) return NO_CROSSHAIR;
  const raw = Math.round(indexAtX(tp, px));
  const index = Math.max(0, Math.min(s.length - 1, raw));
  return { active: s.length > 0, x: xOfIndex(tp, index), y: py, index, time: timeAtIndex(s, index), price: yToPrice(ps, py), inData: s.length > 0 };
}
export { priceToY };
