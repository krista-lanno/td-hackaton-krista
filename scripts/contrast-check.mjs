import { contrast, over, simulate, deltaE, hexToRgb, rgbToHex } from './color-lib.mjs';

/** "#rrggbb" or "rgba(r,g,b,a)" -> opaque hex composited over `bg`. */
export function flatten(css, bg) {
  const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(css);
  if (!m) return css;
  return over(rgbToHex([+m[1], +m[2], +m[3]]), +m[4], bg);
}

/** Returns [{name, value, min, pass}] for one theme. Rules: graphics >= 3:1, text >= 4.5:1, up/down distinguishable under CVD. */
export function checkTheme(t) {
  const out = []; const bg = t.bg;
  const add = (name, value, min) => out.push({ name: `${t.name}: ${name}`, value: Math.round(value * 100) / 100, min, pass: value >= min });
  const g = (name, fg, against = bg) => add(`${name} vs ${against === bg ? 'bg' : against}`, contrast(flatten(fg, bg), against), 3);
  const x = (name, fg, against = bg) => add(`${name} text`, contrast(flatten(fg, bg), flatten(against, bg)), 4.5);
  g('up (candle)', t.up); g('down (candle)', t.down); g('crosshair', t.crosshair); g('hatch', t.hatch); g('live dot', t.live); g('measure line', t.measureLine); g('human line', t.humanLine); g('agent line', t.agentLine); g('warn line', t.warnLine); g('focus ring', t.focus);
  // t.border is a decorative hairline between regions. No control depends on it: selected = accent fill, unselected = 4.5:1 text. Intentionally unchecked.
  x('main', t.text); x('muted', t.textMuted); x('up', t.upText); x('down', t.downText);
  x('on accent', t.accentText, t.accent); x('aqua on accent', t.accentAltText, t.accent); x('on warn pill', t.warnText, t.warnFill);
  add('on up (last price tag)', contrast(flatten(t.onUp, bg), flatten(t.up, bg)), 4.5); add('on down (last price tag)', contrast(flatten(t.onDown, bg), flatten(t.down, bg)), 4.5);
  const up = flatten(t.up, bg), down = flatten(t.down, bg);
  add('up vs down luminance ratio', contrast(up, down), 1.5);
  for (const k of ['deuteranopia', 'protanopia', 'tritanopia']) add(`up vs down deltaE (${k})`, deltaE(simulate(up, k), simulate(down, k)), 25);
  return out;
}
