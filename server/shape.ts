import type { SeriesStore } from '../core/series';
import type { Provenance } from '../core/types';
import { isoTime } from '../core/format';

/** JSON shapes shared by the REST API and the event stream, so an agent sees one vocabulary. */
export const apiProv = (p: Provenance) => ({ source: p.source, ticks: p.ticks, first_tick: p.firstTick === null ? null : isoTime(p.firstTick), last_tick: p.lastTick === null ? null : isoTime(p.lastTick), late_ticks: p.lateTicks, duplicates: p.duplicates, patched: p.patched, backfilled: p.backfilled, confidence: p.confidence });
export const apiCandle = (s: SeriesStore, i: number) => ({ time: isoTime(s.time(i)), open: s.open(i), high: s.high(i), low: s.low(i), close: s.close(i), volume: s.volume(i), provenance: apiProv(s.provenance(i)) });
