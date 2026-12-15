// Regenerate the public API-surface snapshot (test/api-surface.json) after an INTENTIONAL public API
// change. Run: node e2e/update-api-surface.mjs    (requires `npm run build` first)
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'test', 'api-surface.json');
const mod = await import(path.join(here, '..', 'dist', 'index.js'));
const exports = Object.keys(mod).sort();
writeFileSync(out, JSON.stringify({ version: 1, exports }, null, 2) + '\n');
console.log(`wrote ${exports.length} exports -> ${out}`);
