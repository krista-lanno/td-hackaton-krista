import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { priceScaleFixture, timeScaleFixture } from './build';

const dir = join(process.cwd(), 'core', 'fixtures'); // run from the repo root (npm run fixtures)
mkdirSync(dir, { recursive: true });
for (const [name, fx] of [['time-scale', timeScaleFixture()], ['price-scale', priceScaleFixture()]] as const) {
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(fx, null, 0).replace(/\},\{"in"/g, '},\n{"in"') + '\n');
  console.log(`${name}.json: ${Object.entries(fx.functions).map(([k, v]) => `${k} ${v.length}`).join(', ')}`);
}
