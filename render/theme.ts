/** Plain colour tokens. The renderer never hardcodes a colour, so the same Theme can be reused by a Flutter port. */
export interface Theme {
  name: string; bg: string; text: string; textMuted: string; grid: string; border: string;
  up: string; upText: string; down: string; downText: string; onUp: string; onDown: string;
  accent: string; accentText: string; accentAltText: string; focus: string; crosshair: string; live: string;
  warnFill: string; warnText: string; warnLine: string; hatch: string; closure: string; flash: string;
  measureFill: string; measureLine: string; humanLine: string; agentLine: string; agentFill: string; humanFill: string; dim: number;
}
