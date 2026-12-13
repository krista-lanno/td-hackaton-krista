import { indexAtTime, xOfIndex } from '../../core/time-scale';
import { priceToY } from '../../core/price-scale';
import type { OverlayFrame, StaticFrame } from '../frame';
import type { Skin } from './skins/skin';
import { skinC } from './skins/c';
import { dot } from './skins/common';

const DASH: number[] = [4, 4], NODASH: number[] = [], HATCH_STEP = 7;

/**
 * Same two-layer pipeline as the app (static: grid, axes, candles, gaps; overlay: crosshair, measure, annotations).
 * Geometry and candle drawing are unchanged. Everything a person would call "style" is delegated to the active skin.
 */
export class CanvasRenderer {
  readonly skin: Skin;
  constructor(private readonly s: CanvasRenderingContext2D, private readonly o: CanvasRenderingContext2D) { this.skin = skinC; }
  get axisH(): number { return this.skin.axisH; }
  get plotTop(): number { return this.skin.plotTop; }
  gutterWidth(chars: number): number { this.s.font = this.skin.num; return Math.ceil(this.s.measureText('0'.repeat(chars)).width) + this.skin.gutterPad; }

  private begin(ctx: CanvasRenderingContext2D, l: StaticFrame['layout'], bg: string | null): void {
    ctx.setTransform(l.dpr, 0, 0, l.dpr, 0, 0); ctx.clearRect(0, 0, l.width, l.height);
    if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, l.width, l.height); }
    ctx.globalAlpha = 1; ctx.setLineDash(NODASH);
    (ctx as unknown as { letterSpacing: string }).letterSpacing = '0px';
  }

  drawStatic(f: StaticFrame): void {
    const ctx = this.s, { layout: l, theme: t } = f, dpr = l.dpr, px = (v: number) => Math.round(v * dpr) / dpr;
    this.begin(ctx, l, t.bg); ctx.font = this.skin.num; ctx.textBaseline = 'middle';
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, l.plotW, l.plotH); ctx.clip();
    this.skin.grid(ctx, f, px);
    if (f.ready) { this.gaps(ctx, f, px, 0); this.candles(ctx, f); this.gaps(ctx, f, px, 1); }
    ctx.restore();
    this.skin.axes(ctx, f, px);
    if (f.ready && f.store.length > 0) { this.skin.priceTag(ctx, f); this.skin.ribbon?.(ctx, f); }
  }

  private gaps(ctx: CanvasRenderingContext2D, f: StaticFrame, px: (v: number) => number, phase: 0 | 1): void {
    const { theme: t, layout: l, ts } = f, sp = ts.barSpacing;
    for (let g = 0; g < f.gapCount; g++) {
      const m = f.gaps[g], xa = xOfIndex(ts, m.prev), xb = xOfIndex(ts, m.next);
      if (m.kind === 'closure') { // market closed: a single dotted rule, no alarm
        if (phase === 1) continue;
        const x = px((xa + xb) / 2); ctx.fillStyle = t.closure; for (let y = 0; y < l.plotH; y += 6) ctx.fillRect(x, y, 1 / l.dpr, 3);
        continue;
      }
      const w = Math.max(6, Math.min(sp, 40)); this.skin.gap(ctx, f, m, (xa + xb) / 2 - w / 2, w, phase);
    }
  }

  private candles(ctx: CanvasRenderingContext2D, f: StaticFrame): void {
    const { store: s, theme: t, layout: l, ts, ps, first, last } = f, dpr = l.dpr, sp = ts.barSpacing;
    if (last < first) return;
    ctx.globalAlpha = f.dimmed ? t.dim : 1;
    const Y = (p: number) => Math.round(priceToY(ps, p) * dpr), dev = (v: number) => v / dpr;
    if (sp < 2.5) {
      for (let pass = 0; pass < 2; pass++) {
        ctx.fillStyle = pass === 0 ? t.up : t.down;
        let col = NaN, o = 0, h = 0, lo = 0, c = 0;
        const flush = () => { if (Number.isNaN(col) || (c >= o) !== (pass === 0)) return; const y1 = Y(h), y2 = Y(lo); ctx.fillRect(dev(col), dev(y1), dev(1), dev(Math.max(1, y2 - y1))); };
        for (let i = first; i <= last; i++) {
          const cx = Math.floor(xOfIndex(ts, i) * dpr);
          if (cx !== col) { flush(); col = cx; o = s.open(i); h = s.high(i); lo = s.low(i); c = s.close(i); } else { if (s.high(i) > h) h = s.high(i); if (s.low(i) < lo) lo = s.low(i); c = s.close(i); }
        }
        flush();
      }
    } else {
      let bw = Math.max(1, Math.floor(sp * 0.72 * dpr)); if (bw % 2 === 0) bw++;
      const half = (bw - 1) / 2;
      for (let pass = 0; pass < 2; pass++) {
        ctx.fillStyle = pass === 0 ? t.up : t.down;
        for (let i = first; i <= last; i++) {
          if (i === f.forming) continue;
          const o = s.open(i), c = s.close(i); if ((c >= o) !== (pass === 0)) continue;
          const cx = Math.floor(xOfIndex(ts, i) * dpr), yh = Y(s.high(i)), yl = Y(s.low(i)), yo = Y(o), yc = Y(c);
          ctx.fillRect(dev(cx), dev(yh), dev(1), dev(Math.max(1, yl - yh)));
          if (bw > 1) ctx.fillRect(dev(cx - half), dev(Math.min(yo, yc)), dev(bw), dev(Math.max(1, Math.abs(yc - yo))));
        }
      }
      const fi = f.forming;
      if (fi >= first && fi <= last) {
        const o = s.open(fi), c = s.close(fi), up = c >= o, col = up ? t.up : t.down;
        const cx = Math.floor(xOfIndex(ts, fi) * dpr), yh = Y(s.high(fi)), yl = Y(s.low(fi)), yo = Y(o), yc = Y(c), top = Math.min(yo, yc), hh = Math.max(2, Math.abs(yc - yo));
        ctx.fillStyle = col; ctx.fillRect(dev(cx), dev(yh), dev(1), dev(Math.max(1, yl - yh)));
        if (bw > 1) { ctx.globalAlpha = (f.dimmed ? t.dim : 1) * 0.35; ctx.fillRect(dev(cx - half), dev(top), dev(bw), dev(hh)); ctx.globalAlpha = f.dimmed ? t.dim : 1; ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.strokeRect(dev(cx - half) + 0.5 / dpr, dev(top) + 0.5 / dpr, dev(bw) - 1 / dpr, dev(hh) - 1 / dpr); }
      }
    }
    ctx.globalAlpha = 1;
  }

  drawOverlay(f: OverlayFrame): void {
    const ctx = this.o, { layout: l, theme: t, ts } = f, dpr = l.dpr, px = (v: number) => Math.round(v * dpr) / dpr;
    this.begin(ctx, l, null); ctx.font = this.skin.num; ctx.textBaseline = 'middle';
    if (!f.ready) return;
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, l.plotW, l.plotH); ctx.clip();
    for (let i = 0; i < f.offlineCount; i++) this.skin.offline(ctx, f, f.offline[i]);
    for (let i = 0; i < f.flashCount; i++) { const m = f.flashes[i], x = xOfIndex(ts, m.index), w = Math.max(3, ts.barSpacing); ctx.globalAlpha = m.alpha; ctx.fillStyle = t.flash; ctx.fillRect(x - w / 2, 0, w, l.plotH); ctx.globalAlpha = 1; }
    this.annotations(ctx, f);
    this.measure(ctx, f);
    ctx.restore();
    this.skin.crosshair(ctx, f, px);
    this.skin.legend(ctx, f);
    if (!f.measure.active) this.skin.tooltip?.(ctx, f);
    if (f.focusRing) { ctx.strokeStyle = t.focus; ctx.lineWidth = 2; ctx.strokeRect(1, 1, l.width - 2, l.height - 2); }
  }

  private annotations(ctx: CanvasRenderingContext2D, f: OverlayFrame): void {
    const { theme: t, layout: l, ts, ps, store: s } = f;
    for (const a of f.annotations) {
      const agent = a.source.type === 'agent', line = agent ? t.agentLine : t.humanLine, fill = agent ? t.agentFill : t.humanFill;
      const x1 = xOfIndex(ts, indexAtTime(s, a.t1)), y1 = priceToY(ps, a.p1);
      const x2 = a.t2 !== undefined ? xOfIndex(ts, indexAtTime(s, a.t2)) : x1, y2 = a.p2 !== undefined ? priceToY(ps, a.p2) : y1;
      ctx.strokeStyle = line; ctx.fillStyle = fill; ctx.lineWidth = 1.5;
      if (a.kind === 'zone') { const x = Math.min(x1, x2), y = Math.min(y1, y2), w = Math.abs(x2 - x1), h = Math.abs(y2 - y1); ctx.fillRect(x, y, w, h); ctx.setLineDash(DASH); ctx.strokeRect(x, y, w, h); ctx.setLineDash(NODASH); }
      else if (a.kind === 'line' || a.kind === 'measure') { ctx.setLineDash(agent ? DASH : NODASH); ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.setLineDash(NODASH); dot(ctx, x1, y1, line); dot(ctx, x2, y2, line); }
      else dot(ctx, x1, y1, line);
      const lx = Math.min(l.plotW - 20, Math.max(4, a.kind === 'zone' ? Math.min(x1, x2) + 4 : x1 + 8)), ly = Math.min(l.plotH - 12, Math.max(this.skin.plotTop + 34, a.kind === 'zone' ? Math.min(y1, y2) - 12 : y1 - 14));
      this.skin.annLabel(ctx, f, a, agent, lx, ly);
    }
  }

  private measure(ctx: CanvasRenderingContext2D, f: OverlayFrame): void {
    const m = f.measure; if (!m.active || !m.result) return;
    const { ts, ps } = f, r = m.result;
    const x0 = xOfIndex(ts, m.i0), x1 = xOfIndex(ts, m.i1), y0 = priceToY(ps, m.p0), y1 = priceToY(ps, m.p1);
    this.skin.measure(ctx, f, { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0), x0, y0, x1, y1, i0: m.i0, i1: m.i1, up: r.delta >= 0 });
  }
}
