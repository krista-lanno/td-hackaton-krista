// Structural read-only views over a bar series. SeriesStore satisfies these, so scales/measure/stats never depend on storage.
export interface TimeSource { readonly length: number; readonly tfMs: number; time(i: number): number }
export interface OhlcSource extends TimeSource { open(i: number): number; high(i: number): number; low(i: number): number; close(i: number): number }
