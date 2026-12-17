// Regenerate the public API surface snapshot (test/api-surface.json). Run intentionally when the public
// exports of dist/index.js change:  node e2e/update-api-surface.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const mod = await import(path.resolve(here, '../dist/index.js'));
const exports = Object.keys(mod).sort();
const snapshot = { version: 1, exports };
writeFileSync(path.resolve(here, '../test/api-surface.json'), JSON.stringify(snapshot, null, 2) + '\n');
console.log(`wrote ${exports.length} public exports to test/api-surface.json`);
console.log(exports.join(', '));
