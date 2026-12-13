import { formatDuration, formatPct, formatPrice, formatTime, provenanceLine } from '../../core/format';
import { indexAtTime, xOfIndex } from '../../core/time-scale';
import { priceToY } from '../../core/price-scale';
import type { OverlayFrame, StaticFrame, Layout } from '../frame';
import type { Theme } from '../theme';

export const MONO = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
export const MONO_BOLD = '600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
const DASH: number[] = [4, 4], NODASH: number[] = [], HATCH_STEP = 7;

/** Two independent layers: static (grid, axes, candles, gaps) and overlay (crosshair, measure, annotations, flashes). */
export class CanvasRenderer {
  constructor(private readonly s: CanvasRenderingContext2D, private readonly o: CanvasRenderingContext2D) {}

  /** Width in css px of the fixed price gutter for labels with `chars` characters. Stable: only changes when digit count changes. */
  gutterWidth(chars: number): number { this.s.font = MONO; return Math.ceil(this.s.measureText('0'.repeat(chars)).width) + 18; }

  private begin(ctx: CanvasRenderingContext2D, l: Layout, bg: string | null, theme: Theme): void {
    ctx.setTransform(l.dpr, 0, 0, l.dpr, 0, 0);
    ctx.clearRect(0, 0, l.width, l.height);
    if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, l.width, l.height); }
    void theme;
  }

  drawStatic(f: StaticFrame): void {
    const ctx = this.s, { layout: l, theme: t } = f, dpr = l.dpr, px = (v: number) => Math.round(v * dpr) / dpr;
    this.begin(ctx, l, t.bg, t);
    ctx.font = MONO; ctx.textBaseline = 'middle';
    // clip the plot so nothing bleeds into the gutter
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, l.plotW, l.plotH); ctx.clip();
    // grid
    ctx.fillStyle = t.grid;
    for (let i = 0; i < f.ticks.length; i++) { const y = px(priceToY(f.ps, f.ticks[i])); ctx.fillRect(0, y, l.plotW, 1 / dpr); }
    for (let i = 0; i < f.labels.length; i++) { const x = px(f.labels[i].x); ctx.fillRect(x, 0, 1 / dpr, l.plotH); }
    if (f.ready) {
      this.gaps(ctx, f, px);
      this.candles(ctx, f);
    }
    ctx.restore();
    // axes: price gutter + time strip
    ctx.textAlign = 'left'; ctx.fillStyle = t.textMuted;
    for (let i = 0; i < f.ticks.length; i++) { const y = priceToY(f.ps, f.ticks[i]); if (y > 8 && y < l.plotH - 8) ctx.fillText(formatPrice(f.ticks[i], f.tickDecimals), l.plotW + 8, y); }
    ctx.textAlign = 'center';
    for (let i = 0; i < f.labels.length; i++) { const lb = f.labels[i]; ctx.fillStyle = lb.major ? t.text : t.textMuted; ctx.font = lb.major ? MONO_BOLD : MONO; ctx.fillText(lb.text, lb.x, l.plotH + l.axisH / 2); }
    ctx.font = MONO;
    ctx.fillStyle = t.border; ctx.fillRect(l.plotW, 0, 1 / dpr, l.plotH); ctx.fillRect(0, l.plotH, l.plotW, 1 / dpr);
    if (f.ready && f.store.length > 0) this.lastPriceTag(ctx, f);
  }

  private gaps(ctx: CanvasRenderingContext2D, f: StaticFrame, px: (v: number) => number): void {
    const { theme: t, layout: l, ts } = f, sp = ts.barSpacing;
    for (let g = 0; g < f.gapCount; g++) {
      const m = f.gaps[g], xa = xOfIndex(ts, m.prev), xb = xOfIndex(ts, m.next);
      if (m.kind === 'closure') { // market closed: a single dotted rule, no alarm
        const x = px((xa + xb) / 2); ctx.fillStyle = t.closure;
        for (let y = 0; y < l.plotH; y += 6) ctx.fillRect(x, y, 1 / l.dpr, 3);
        continue;
      }
      const w = Math.max(6, Math.min(sp, 40)), x0 = (xa + xb) / 2 - w / 2;
      // diagonal hatch, not colour alone
      ctx.save(); ctx.beginPath(); ctx.rect(x0, 0, w, l.plotH); ctx.clip();
      ctx.strokeStyle = t.hatch; ctx.lineWidth = 1; ctx.beginPath();
      for (let k = -l.plotH; k < w + l.plotH; k += HATCH_STEP) { ctx.moveTo(x0 + k, l.plotH); ctx.lineTo(x0 + k + l.plotH, 0); }
      ctx.stroke(); ctx.restore();
      ctx.fillStyle = t.warnLine; ctx.fillRect(px(x0), 0, 1 / l.dpr, l.plotH); ctx.fillRect(px(x0 + w), 0, 1 / l.dpr, l.plotH);
    }
  }

  private candles(ctx: CanvasRenderingContext2D, f: StaticFrame): void {
    const { store: s, theme: t, layout: l, ts, ps, first, last } = f, dpr = l.dpr, sp = ts.barSpacing;
    if (last < first) return;
    ctx.globalAlpha = f.dimmed ? t.dim : 1;
    const Y = (p: number) => Math.round(priceToY(ps, p) * dpr);
    const dev = (v: number) => v / dpr;
    if (sp < 2.5) { // decimate: one device-pixel column per group of bars
      for (let pass = 0; pass < 2; pass++) {
        ctx.fillStyle = pass === 0 ? t.up : t.down;
        let col = NaN, o = 0, h = 0, lo = 0, c = 0;
        const flush = () => { if (Number.isNaN(col) || (c >= o) !== (pass === 0)) return; const y1 = Y(h), y2 = Y(lo); ctx.fillRect(dev(col), dev(y1), dev(1), dev(Math.max(1, y2 - y1))); };
        for (let i = first; i <= last; i++) {
          const cx = Math.floor(xOfIndex(ts, i) * dpr);
          if (cx !== col) { flush(); col = cx; o = s.open(i); h = s.high(i); lo = s.low(i); c = s.close(i); }
          else { if (s.high(i) > h) h = s.high(i); if (s.low(i) < lo) lo = s.low(i); c = s.close(i); }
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
          const o = s.open(i), c = s.close(i);
          if ((c >= o) !== (pass === 0)) continue;
          const cx = Math.floor(xOfIndex(ts, i) * dpr), yh = Y(s.high(i)), yl = Y(s.low(i)), yo = Y(o), yc = Y(c);
          ctx.fillRect(dev(cx), dev(yh), dev(1), dev(Math.max(1, yl - yh)));
          if (bw > 1) ctx.fillRect(dev(cx - half), dev(Math.min(yo, yc)), dev(bw), dev(Math.max(1, Math.abs(yc - yo))));
        }
      }
      const fi = f.forming;
      if (fi >= first && fi <= last) { // forming bar: translucent body + outline, so it never reads as a closed bar
        const o = s.open(fi), c = s.close(fi), up = c >= o, col = up ? t.up : t.down;
        const cx = Math.floor(xOfIndex(ts, fi) * dpr), yh = Y(s.high(fi)), yl = Y(s.low(fi)), yo = Y(o), yc = Y(c), top = Math.min(yo, yc), hh = Math.max(2, Math.abs(yc - yo));
        ctx.fillStyle = col; ctx.fillRect(dev(cx), dev(yh), dev(1), dev(Math.max(1, yl - yh)));
        if (bw > 1) { ctx.globalAlpha = (f.dimmed ? t.dim : 1) * 0.35; ctx.fillRect(dev(cx - half), dev(top), dev(bw), dev(hh)); ctx.globalAlpha = f.dimmed ? t.dim : 1; ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.strokeRect(dev(cx - half) + 0.5 / dpr, dev(top) + 0.5 / dpr, dev(bw) - 1 / dpr, dev(hh) - 1 / dpr); }
      }
    }
    ctx.globalAlpha = 1;
  }

  private lastPriceTag(ctx: CanvasRenderingContext2D, f: StaticFrame): void {
    const { theme: t, layout: l, ps } = f, y = priceToY(ps, f.lastClose);
    if (y < 0 || y > l.plotH) return;
    const col = f.lastUp ? t.up : t.down;
    ctx.save(); ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.globalAlpha = 0.6; ctx.setLineDash(DASH);
    ctx.beginPath(); ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(l.plotW, Math.round(y) + 0.5); ctx.stroke(); ctx.restore();
    const h = 18, yy = Math.min(l.plotH - h / 2, Math.max(h / 2, y));
    ctx.fillStyle = col; ctx.fillRect(l.plotW, yy - h / 2, l.gutterW, h);
    arrow(ctx, l.plotW + 9, yy, 4, f.lastUp, f.lastUp ? t.onUp : t.onDown);
    ctx.fillStyle = f.lastUp ? t.onUp : t.onDown; ctx.font = MONO_BOLD; ctx.textAlign = 'left'; ctx.fillText(formatPrice(f.lastClose, f.tickDecimals + 1), l.plotW + 17, yy + 0.5); ctx.font = MONO;
  }

  drawOverlay(f: OverlayFrame): void {
    const ctx = this.o, { layout: l, theme: t, ts, ps } = f, dpr = l.dpr, px = (v: number) => Math.round(v * dpr) / dpr;
    this.begin(ctx, l, null, t);
    ctx.font = MONO; ctx.textBaseline = 'middle';
    if (!f.ready) return;
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, l.plotW, l.plotH); ctx.clip();
    // integrity marks: reconnect windows along the top edge
    for (let i = 0; i < f.offlineCount; i++) {
      const m = f.offline[i], w = Math.max(3, m.x1 - m.x0);
      ctx.globalAlpha = 0.16; ctx.fillStyle = t.warnLine; ctx.fillRect(m.x0, 0, w, l.plotH); ctx.globalAlpha = 1; // tinted band for the whole window, not just a mark
      ctx.fillStyle = t.warnLine; ctx.fillRect(m.x0, 0, w, 3);
      if (w > 56) { ctx.fillStyle = t.warnText; ctx.fillStyle = t.warnFill; ctx.fillRect(m.x0, 3, Math.min(w, ctx.measureText(m.text).width + 10), 15); ctx.fillStyle = t.warnText; ctx.textAlign = 'left'; ctx.fillText(m.text, m.x0 + 5, 11); }
    }
    // late-data patch flash
    for (let i = 0; i < f.flashCount; i++) {
      const m = f.flashes[i], x = xOfIndex(ts, m.index), w = Math.max(3, ts.barSpacing);
      ctx.globalAlpha = m.alpha; ctx.fillStyle = t.flash; ctx.fillRect(x - w / 2, 0, w, l.plotH); ctx.globalAlpha = 1;
    }
    this.annotations(ctx, f);
    this.measure(ctx, f);
    ctx.restore();
    // crosshair
    const c = f.crosshair;
    if (c.active) {
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, l.plotW, l.plotH); ctx.clip();
      ctx.strokeStyle = t.crosshair; ctx.lineWidth = 1; ctx.setLineDash(DASH);
      ctx.beginPath(); ctx.moveTo(px(c.x) + 0.5 / dpr, 0); ctx.lineTo(px(c.x) + 0.5 / dpr, l.plotH); ctx.moveTo(0, px(c.y) + 0.5 / dpr); ctx.lineTo(l.plotW, px(c.y) + 0.5 / dpr); ctx.stroke(); ctx.setLineDash(NODASH); ctx.restore();
      chip(ctx, t.accent, t.accentText, formatPrice(c.price, f.decimals), l.plotW, c.y - 9, l.gutterW, 18, 'left', 8);
      const label = f.store.tfMs >= 86_400_000 ? formatTime(c.time, f.tz, 'full').slice(0, 10) : formatTime(c.time, f.tz, 'full');
      const w = Math.ceil(ctx.measureText(label).width) + 14; chip(ctx, t.accent, t.accentText, label, Math.min(l.plotW - w, Math.max(0, c.x - w / 2)), l.plotH + 3, w, 18, 'center');
    }
    this.legend(ctx, f);
    if (f.focusRing) { ctx.strokeStyle = t.focus; ctx.lineWidth = 2; ctx.strokeRect(1, 1, l.width - 2, l.height - 2); }
  }

  private legend(ctx: CanvasRenderingContext2D, f: OverlayFrame): void {
    const { store: s, theme: t } = f, i = f.legend.index;
    if (!f.legend.show || i < 0 || i >= s.length) return;
    const o = s.open(i), h = s.high(i), l = s.low(i), c = s.close(i), up = c >= o, d = f.decimals + 1;
    // Narrow plots: the status pill owns the top-right corner, so the legend drops below it (and the integrity chip) and wraps to two rows.
    const narrow = f.layout.plotW < 560; let x = 10, y = narrow ? 76 : 16, n = 0; ctx.textAlign = 'left';
    // Halo in the background colour keeps the legend readable over candles (it is an overlay, not a panel).
    const fillText = ctx.fillText.bind(ctx); ctx.lineJoin = 'round'; ctx.lineWidth = 4; ctx.strokeStyle = t.bg;
    const halo = (txt: string, tx: number, ty: number) => { ctx.strokeText(txt, tx, ty); fillText(txt, tx, ty); };
    for (const [k, v] of [['O', o], ['H', h], ['L', l], ['C', c]] as const) { if (narrow && n++ === 2) { x = 10; y += 16; } ctx.fillStyle = t.textMuted; halo(k, x, y); x += 10; ctx.fillStyle = t.text; const txt = formatPrice(v, d); halo(txt, x, y); x += ctx.measureText(txt).width + 10; }
    arrow(ctx, x + 4, y, 4, up, up ? t.upText : t.downText); x += 14;
    ctx.fillStyle = up ? t.upText : t.downText; halo(formatPct(o !== 0 ? ((c - o) / o) * 100 : 0), x, y); x += 64;
    if (s.volume(i) > 0) { ctx.fillStyle = t.textMuted; halo(`V ${Math.round(s.volume(i))}`, x, y); }
    // Provenance row, on hover only: where this bar came from and whether to trust it.
    if (f.crosshair.active) {
      const p = s.provenance(i), line = provenanceLine(p, f.tz), reduced = p.confidence === 'reduced'; y += 16; x = 10;
      if (reduced) { ctx.fillStyle = t.warnLine; halo('!', x, y); x += 12; }
      ctx.fillStyle = reduced ? t.text : t.textMuted; halo(line, x, y);
    }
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
      else { dot(ctx, x1, y1, line); }
      const lx = Math.min(l.plotW - 20, Math.max(4, a.kind === 'zone' ? Math.min(x1, x2) + 4 : x1 + 8)), ly = Math.min(l.plotH - 12, Math.max(34, a.kind === 'zone' ? Math.min(y1, y2) - 12 : y1 - 14));
      const text = agent ? `agent ${a.source.name}${a.label ? ': ' + a.label : ''}` : a.label || a.kind;
      const txt = text.length > 46 ? text.slice(0, 45) + '…' : text, w = Math.ceil(ctx.measureText(txt).width) + 14;
      if (agent) chip(ctx, t.accent, t.accentText, txt, Math.min(lx, l.plotW - w - 2), ly - 9, w, 18, 'center');
      else { ctx.fillStyle = t.bg; ctx.fillRect(lx, ly - 9, w, 18); ctx.strokeStyle = t.humanLine; ctx.lineWidth = 1; ctx.strokeRect(lx + 0.5, ly - 8.5, w - 1, 17); ctx.fillStyle = t.upText; ctx.textAlign = 'center'; ctx.fillText(txt, lx + w / 2, ly + 0.5); }
    }
  }

  private measure(ctx: CanvasRenderingContext2D, f: OverlayFrame): void {
    const m = f.measure; if (!m.active || !m.result) return;
    const { theme: t, layout: l, ts, ps } = f, r = m.result;
    const x0 = xOfIndex(ts, m.i0), x1 = xOfIndex(ts, m.i1), y0 = priceToY(ps, m.p0), y1 = priceToY(ps, m.p1);
    const x = Math.min(x0, x1), y = Math.min(y0, y1), w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
    ctx.fillStyle = t.measureFill; ctx.fillRect(x, y, w, h); ctx.strokeStyle = t.measureLine; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, w, h);
    dot(ctx, x0, y0, t.measureLine); dot(ctx, x1, y1, t.measureLine);
    const up = r.delta >= 0, lines = [`${formatPct(r.pct)}  ${r.delta >= 0 ? '+' : ''}${formatPrice(r.delta, f.decimals + 1)}`, `${r.bars} bars  ${r.closedMs > 0 ? `${formatDuration(r.elapsedMs)} (${formatDuration(r.activeMs)} open)` : formatDuration(r.elapsedMs)}`, `H ${formatPrice(r.high, f.decimals)}  L ${formatPrice(r.low, f.decimals)}  DD ${r.maxDrawdownPct.toFixed(2)}%`];
    ctx.font = MONO_BOLD; let wMax = 0; for (const s of lines) wMax = Math.max(wMax, ctx.measureText(s).width);
    const bw = Math.ceil(wMax) + 34, bh = 56, bx = Math.min(l.plotW - bw - 6, Math.max(6, x1 + 10)), by = Math.min(l.plotH - bh - 6, Math.max(24, (y1 < y0 ? y1 : y1 - bh) - 6));
    ctx.fillStyle = t.accent; ctx.fillRect(bx, by, bw, bh);
    arrow(ctx, bx + 13, by + 13, 4, up, t.accentAltText);
    ctx.textAlign = 'left'; ctx.fillStyle = t.accentAltText; ctx.fillText(lines[0], bx + 24, by + 13); ctx.font = MONO; ctx.fillStyle = t.accentText; ctx.fillText(lines[1], bx + 10, by + 30); ctx.fillText(lines[2], bx + 10, by + 46);
    if (r.missingBars > 0) { ctx.fillStyle = t.warnFill; ctx.fillRect(bx + bw - 62, by - 15, 62, 15); ctx.fillStyle = t.warnText; ctx.fillText(`${r.missingBars} missing`, bx + bw - 58, by - 7); }
  }
}

function arrow(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, up: boolean, color: string): void {
  ctx.fillStyle = color; ctx.beginPath();
  if (up) { ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r, cy + r * 0.8); ctx.lineTo(cx - r, cy + r * 0.8); } else { ctx.moveTo(cx, cy + r); ctx.lineTo(cx + r, cy - r * 0.8); ctx.lineTo(cx - r, cy - r * 0.8); }
  ctx.closePath(); ctx.fill();
}
function dot(ctx: CanvasRenderingContext2D, x: number, y: number, color: string): void { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill(); }
function chip(ctx: CanvasRenderingContext2D, fill: string, text: string, label: string, x: number, y: number, w: number, h: number, align: 'left' | 'center', pad = 0): void {
  ctx.fillStyle = fill; ctx.fillRect(x, y, w, h); ctx.fillStyle = text; ctx.textAlign = align;
  ctx.fillText(label, align === 'center' ? x + w / 2 : x + pad, y + h / 2 + 0.5); ctx.textAlign = 'left';
}
