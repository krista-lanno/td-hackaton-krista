import { describe, it, expect } from 'vitest';
// @ts-ignore plain ESM helper shared with the CLI script
import { checkTheme } from '../scripts/contrast-check.mjs';
import theme from './theme.json';

describe('theme tokens', () => {
  for (const t of Object.values(theme.themes)) it(`${t.name}: contrast and colour-blind checks`, () => {
    const failed = (checkTheme(t) as Array<{ name: string; value: number; min: number; pass: boolean }>).filter((r) => !r.pass);
    expect(failed).toEqual([]);
  });
  it('only palette colours and the three documented derived tints are used for solid tokens', () => {
    const allowed = new Set([...Object.values(theme.palette), ...Object.values(theme.derived)].map((c) => c.toLowerCase()));
    for (const t of Object.values(theme.themes)) for (const [k, v] of Object.entries(t)) if (typeof v === 'string' && v.startsWith('#')) expect(allowed.has(v.toLowerCase()), `${t.name}.${k} = ${v}`).toBe(true);
  });
});
