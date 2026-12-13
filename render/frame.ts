import type { Annotation } from '../core/annotations';
import type { Crosshair } from '../core/crosshair';
import type { MeasureResult } from '../core/measure';
import type { PriceScale } from '../core/price-scale';
import type { SeriesStore } from '../core/series';
import type { AxisLabel, TimeScaleParams } from '../core/time-scale';
import type { TzOffset } from '../core/format';
import type { Theme } from './theme';

export interface Layout { width: number; height: number; plotW: number; plotH: number; gutterW: number; axisH: number; dpr: number }
export interface GapMark { prev: number; next: number; kind: 'missing' | 'closure'; missing: number }

/** Everything the static layer needs. The controller owns and mutates one instance, so nothing is allocated per frame. */
export interface StaticFrame {
  theme: Theme; layout: Layout; store: SeriesStore; tz: TzOffset;
  first: number; last: number; ts: TimeScaleParams; ps: PriceScale;
  ticks: number[]; tickDecimals: number; labels: AxisLabel[]; gaps: GapMark[]; gapCount: number;
  forming: number; dimmed: boolean; lastClose: number; lastUp: boolean;
  ready: boolean; tfMs: number;
}
export interface FlashMark { index: number; alpha: number }
export interface OfflineMark { x0: number; x1: number; text: string }
export interface MeasureView { active: boolean; i0: number; p0: number; i1: number; p1: number; result: MeasureResult | null }
export interface Legend { index: number; show: boolean }

export interface OverlayFrame {
  theme: Theme; layout: Layout; store: SeriesStore; tz: TzOffset; ts: TimeScaleParams; ps: PriceScale; decimals: number;
  crosshair: Crosshair; measure: MeasureView; flashes: FlashMark[]; flashCount: number;
  offline: OfflineMark[]; offlineCount: number; annotations: Annotation[]; legend: Legend; focusRing: boolean; ready: boolean;
}
