import type { GapMark, OfflineMark, OverlayFrame, StaticFrame } from '../../frame';
import type { Annotation } from '../../../core/annotations';

export type C = CanvasRenderingContext2D;
export type Px = (v: number) => number;
export interface MeasureGeom { x: number; y: number; w: number; h: number; x0: number; y0: number; x1: number; y1: number; i0: number; i1: number; up: boolean }

/** Everything a visual direction decides. The renderer owns geometry and candles; a skin owns type, chrome and overlays. */
export interface Skin {
  id: string; axisH: number; plotTop: number; gutterPad: number; num: string;
  grid(c: C, f: StaticFrame, px: Px): void;
  axes(c: C, f: StaticFrame, px: Px): void;
  priceTag(c: C, f: StaticFrame): void;
  ribbon?(c: C, f: StaticFrame): void;
  gap(c: C, f: StaticFrame, m: GapMark, x0: number, ww: number, phase: 0 | 1): void;
  offline(c: C, f: OverlayFrame, m: OfflineMark): void;
  annLabel(c: C, f: OverlayFrame, a: Annotation, agent: boolean, lx: number, ly: number): void;
  measure(c: C, f: OverlayFrame, g: MeasureGeom): void;
  crosshair(c: C, f: OverlayFrame, px: Px): void;
  legend(c: C, f: OverlayFrame): void;
  tooltip?(c: C, f: OverlayFrame): void;
}
