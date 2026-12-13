import { formatDuration, formatPct, formatPrice, provenanceLine } from '../../../core/format';
import { priceToY } from '../../../core/price-scale';
import type { Skin } from './skin';
import { arrow, crossTime, dot, halo, hatch, rrect, stamp, tw, tx } from './common';

/**
 * C. Quiet. Minimalist premium: one grotesque, almost no ink. No axis lines, no boxes on the axes, no fills except where a state needs one.
 * Numbers stay put top left; context (time, provenance) follows the cursor in a small plain card.
 */
const FF = '"Familjen Grotesk", system-ui, sans-serif';
const N = `400 11.5px ${FF}`, NM = `500 12px ${FF}`, NB = `600 12px ${FF}`;

export const skinC: Skin = {
  id: 'c', axisH: 32, plotTop: 0, gutterPad: 28, num: N,

  grid(c, f, px) {
    const { theme: t, layout: l, ps } = f; c.fillStyle = t.text; c.globalAlpha = 0.07;
    for (const tk of f.ticks) c.fillRect(0, px(priceToY(ps, tk)), l.plotW, 1 / l.dpr);
    c.globalAlpha = 1;
  },

  axes(c, f) {
    const { theme: t, layout: l } = f; c.font = N; c.textBaseline = 'middle'; c.textAlign = 'left'; c.fillStyle = t.textMuted;
    const yLast = priceToY(f.ps, f.lastClose);
    for (const tk of f.ticks) { const y = priceToY(f.ps, tk); if (y > 8 && y < l.plotH - 8 && Math.abs(y - yLast) > 12) c.fillText(formatPrice(tk, f.tickDecimals), l.plotW + 14, y); }
    for (const lb of f.labels) { c.font = lb.major ? NM : N; tx(c, lb.text, lb.x, l.plotH + 19, lb.major ? t.text : t.textMuted, 'center'); }
  },

  priceTag(c, f) {
    const { theme: t, layout: l, ps } = f, y = priceToY(ps, f.lastClose); if (y < 0 || y > l.plotH) return;
    const col = f.lastUp ? t.up : t.down, txtc = f.lastUp ? t.upText : t.downText, h = 20, yy = Math.min(l.plotH - h / 2, Math.max(h / 2, y));
    c.save(); c.strokeStyle = col; c.globalAlpha = 0.4; c.beginPath(); c.moveTo(0, Math.round(y) + 0.5); c.lineTo(l.plotW, Math.round(y) + 0.5); c.stroke(); c.restore();
    c.fillStyle = t.bg; c.fillRect(l.plotW + 1, yy - h / 2, l.gutterW, h); c.fillStyle = col; c.fillRect(l.plotW + 2, yy - h / 2, 3, h);
    arrow(c, l.plotW + 15, yy, 3.5, f.lastUp, txtc); c.font = NB; tx(c, formatPrice(f.lastClose, f.tickDecimals + 1), l.plotW + 24, yy + 0.5, txtc);
  },

  gap(c, f, m, x0, ww, phase) {
    const { theme: t, layout: l } = f;
    if (phase === 0) { c.globalAlpha = 0.7; hatch(c, x0, ww, l.plotH, 7, t.hatch); c.globalAlpha = 1; return; }
    c.font = NB; const s = `${m.missing} missing`, w = tw(c, s) + 14; if (ww < 14 && w > 0) { /* label sits over the neighbours on purpose: it is the one loud thing here */ }
    c.fillStyle = t.bg; rrect(c, x0 + ww / 2 - w / 2, 8, w, 20, 3); c.fill(); c.strokeStyle = t.warnLine; c.lineWidth = 1; c.stroke(); tx(c, s, x0 + ww / 2, 18.5, t.text, 'center'); c.font = N;
  },

  offline(c, f, m) {
    const { theme: t, layout: l } = f, w = Math.max(3, m.x1 - m.x0);
    c.globalAlpha = 0.1; c.fillStyle = t.warnLine; c.fillRect(m.x0, 0, w, l.plotH); c.globalAlpha = 1; c.fillRect(m.x0, 0, w, 2);
    if (w > 56) { c.font = NM; halo(c, m.text.charAt(0).toUpperCase() + m.text.slice(1), m.x0 + 8, 18, t.bg, t.text, 5); c.font = N; }
  },

  annLabel(c, f, a, agent, lx, ly) {
    const { theme: t, layout: l } = f; c.font = NM; c.textBaseline = 'middle';
    const s = agent ? `agent · ${a.source.name}${a.label ? ' · ' + a.label : ''}` : a.label || a.kind, w = Math.ceil(tw(c, s)) + 26, x = Math.min(lx, l.plotW - w - 2);
    c.globalAlpha = 0.94; c.fillStyle = t.bg; rrect(c, x, ly - 10, w, 20, 3); c.fill(); c.globalAlpha = 1; c.strokeStyle = t.border; c.lineWidth = 1; c.stroke();
    if (agent) { c.fillStyle = t.accent; c.fillRect(x + 7, ly - 4, 8, 8); c.strokeStyle = t.text; c.globalAlpha = 0.5; c.strokeRect(x + 7.5, ly - 3.5, 7, 7); c.globalAlpha = 1; } else dot(c, x + 11, ly, t.humanLine, 4);
    tx(c, s, x + 21, ly + 0.5, t.text); c.font = N;
  },

  measure(c, f, g) {
    const { theme: t, layout: l, decimals } = f, r = f.measure.result!;
    c.fillStyle = t.measureFill; c.fillRect(g.x, g.y, g.w, g.h); c.strokeStyle = t.measureLine; c.lineWidth = 1; c.globalAlpha = 0.8; c.beginPath(); c.moveTo(g.x, g.y + 0.5); c.lineTo(g.x + g.w, g.y + 0.5); c.moveTo(g.x, g.y + g.h + 0.5); c.lineTo(g.x + g.w, g.y + g.h + 0.5); c.stroke(); c.globalAlpha = 1;
    dot(c, g.x0, g.y0, t.measureLine, 3.5); dot(c, g.x1, g.y1, t.measureLine, 3.5);
    const l1 = `${formatPct(r.pct)}`, l1b = `${r.delta >= 0 ? '+' : ''}${formatPrice(r.delta, decimals + 1)}`, l2 = `${r.bars} bars · ${r.closedMs > 0 ? `${formatDuration(r.elapsedMs)} (${formatDuration(r.activeMs)} open)` : formatDuration(r.elapsedMs)}`, l3 = `H ${formatPrice(r.high, decimals)}   L ${formatPrice(r.low, decimals)}   DD ${r.maxDrawdownPct.toFixed(2)}%`;
    c.font = `600 16px ${FF}`; const w1 = tw(c, l1); c.font = N; const wMax = Math.max(w1 + tw(c, l1b) + 40, tw(c, l2), tw(c, l3)) + 28, bw = Math.ceil(wMax), bh = 78;
    const bx = Math.min(l.plotW - bw - 6, Math.max(6, g.x1 + 12)), by = Math.min(l.plotH - bh - 6, Math.max(8, (g.y1 < g.y0 ? g.y1 : g.y1 - bh) - 6));
    c.fillStyle = t.bg; rrect(c, bx, by, bw, bh, 4); c.fill(); c.strokeStyle = t.border; c.lineWidth = 1; c.stroke();
    arrow(c, bx + 16, by + 20, 4.5, g.up, g.up ? t.upText : t.downText); c.font = `600 16px ${FF}`; tx(c, l1, bx + 28, by + 21, g.up ? t.upText : t.downText); c.font = NM; tx(c, l1b, bx + 28 + w1 + 10, by + 22, t.text);
    c.font = N; tx(c, l2, bx + 14, by + 43, t.textMuted); tx(c, l3, bx + 14, by + 61, t.textMuted);
    if (r.missingBars > 0) { c.font = NM; const s = `${r.missingBars} missing`, w = tw(c, s) + 14; c.fillStyle = t.warnFill; rrect(c, bx + bw - w, by - 22, w, 18, 3); c.fill(); tx(c, s, bx + bw - w + 7, by - 12.5, t.warnText); }
  },

  crosshair(c, f, px) {
    const cr = f.crosshair; if (!cr.active) return; const { theme: t, layout: l, ps } = f, dpr = l.dpr;
    c.save(); c.beginPath(); c.rect(0, 0, l.plotW, l.plotH); c.clip(); c.strokeStyle = t.crosshair; c.lineWidth = 1; c.beginPath(); c.moveTo(px(cr.x) + 0.5 / dpr, 0); c.lineTo(px(cr.x) + 0.5 / dpr, l.plotH); c.stroke();
    if (cr.inData && cr.index >= 0 && cr.index < f.store.length) { const y = priceToY(ps, f.store.close(cr.index)); c.fillStyle = t.bg; c.beginPath(); c.arc(px(cr.x) + 0.5 / dpr, y, 4.5, 0, Math.PI * 2); c.fill(); c.strokeStyle = t.text; c.lineWidth = 1.5; c.stroke(); }
    c.restore();
    c.font = NB; c.fillStyle = t.bg; c.fillRect(l.plotW + 1, cr.y - 12, l.gutterW, 24); c.fillStyle = t.text; c.fillRect(l.plotW + 2, cr.y - 10, 3, 20); tx(c, formatPrice(cr.price, f.decimals), l.plotW + 14, cr.y + 0.5, t.text);
    c.font = NM; const lab = crossTime(cr.time, f.tz, f.store.tfMs), w = Math.ceil(tw(c, lab)) + 16, x = Math.min(l.plotW - w, Math.max(0, cr.x - w / 2)); c.fillStyle = t.bg; c.fillRect(x, l.plotH + 6, w, 22); c.fillStyle = t.text; c.fillRect(x, l.plotH + 26, w, 2); tx(c, lab, x + w / 2, l.plotH + 17, t.text, 'center');
  },

  legend(c, f) {
    const { store: s, theme: t } = f, i = f.legend.index; if (!f.legend.show || i < 0 || i >= s.length) return;
    const o = s.open(i), h = s.high(i), lo = s.low(i), cl = s.close(i), up = cl >= o, d = f.decimals + 1, narrow = f.layout.plotW < 560;
    let x = 14, y = narrow ? 84 : 22, n = 0; c.textBaseline = 'middle';
    for (const [k, v] of [['O', o], ['H', h], ['L', lo], ['C', cl]] as const) {
      if (narrow && n++ === 2) { x = 14; y += 18; }
      c.font = N; halo(c, k, x, y, t.bg, t.textMuted, 4); x += tw(c, k) + 5; c.font = NM; const txt = formatPrice(v, d); halo(c, txt, x, y, t.bg, t.text, 4); x += tw(c, txt) + 16;
    }
    arrow(c, x + 3, y, 3.5, up, up ? t.upText : t.downText); c.font = NM; halo(c, formatPct(o !== 0 ? ((cl - o) / o) * 100 : 0), x + 11, y, t.bg, up ? t.upText : t.downText, 4); x += 70;
    if (s.volume(i) > 0) { c.font = N; halo(c, `Vol ${Math.round(s.volume(i))}`, x, y, t.bg, t.textMuted, 4); }
  },

  tooltip(c, f) {
    const cr = f.crosshair; if (!cr.active || cr.index < 0 || cr.index >= f.store.length) return;
    const { theme: t, layout: l, store: s } = f, p = s.provenance(cr.index), parts = provenanceLine(p, f.tz).split(' · '), reduced = p.confidence === 'reduced';
    const lines = [stamp(s.time(cr.index), f.tz, s.tfMs), parts.slice(0, 2).join(' · '), ...parts.slice(2)];
    c.font = N; let wMax = 0; for (const ln of lines) wMax = Math.max(wMax, tw(c, ln)); const w = Math.ceil(wMax) + 28, h = lines.length * 17 + 16;
    let x = cr.x + 18; if (x + w > l.plotW - 6) x = Math.max(6, cr.x - 18 - w); const y = Math.min(l.plotH - h - 8, Math.max(46, cr.y - h / 2));
    c.globalAlpha = 0.96; c.fillStyle = t.bg; rrect(c, x, y, w, h, 4); c.fill(); c.globalAlpha = 1; c.strokeStyle = t.border; c.lineWidth = 1; c.stroke();
    lines.forEach((ln, k) => { c.font = k === 0 ? NM : N; const warn = reduced && k === lines.length - 1; if (warn) { c.fillStyle = t.warnLine; c.fillRect(x + 10, y + 12 + k * 17, 3, 3); } tx(c, ln, x + 14, y + 16 + k * 17, k === 0 || warn ? t.text : t.textMuted); });
    c.font = N;
  },
};
