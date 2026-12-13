// node scripts/contrast.mjs : validates demo/theme.json. Exit code 1 on any failure.
import { readFileSync } from 'node:fs';
import { checkTheme } from './contrast-check.mjs';
const theme = JSON.parse(readFileSync(new URL('../demo/theme.json', import.meta.url), 'utf8'));
let bad = 0;
for (const t of Object.values(theme.themes)) for (const r of checkTheme(t)) { if (!r.pass) bad++; console.log(`${r.pass ? 'ok  ' : 'FAIL'} ${r.name}: ${r.value} (min ${r.min})`); }
console.log(bad ? `\n${bad} check(s) failed` : '\nall contrast and colour-blind checks passed');
process.exit(bad ? 1 : 0);
