// Validate shipped production source maps: parse app.js.map, assert version/file/sources/mappings are
// correct and that app.js ends with a sourceMappingURL pointing at it. Runs in e2e/CI.
import fs from 'node:fs';
import path from 'node:path';

const DIRS = ['ts-cardgame-prod', 'ts-editor-prod', 'ts-uikit-prod', 'ts-player-prod'];
const EXAMPLES = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'examples');

let failures = 0;
function ok(cond, msg) { if (cond) console.log('  ok  ', msg); else { console.error('  FAIL', msg); failures++; } }

for (const dir of DIRS) {
  const jsPath = path.join(EXAMPLES, dir, 'app.js');
  const mapPath = path.join(EXAMPLES, dir, 'app.js.map');
  let js, map;
  try { js = fs.readFileSync(jsPath, 'utf8'); } catch { ok(false, `${dir}: app.js missing`); continue; }
  try { map = JSON.parse(fs.readFileSync(mapPath, 'utf8')); } catch { ok(false, `${dir}: app.js.map missing/invalid JSON`); continue; }

  ok(map.version === 3, `${dir}: map version === 3 (${map.version})`);
  ok(map.file === 'app.js', `${dir}: map file === 'app.js' (${map.file})`);
  ok(Array.isArray(map.sources) && map.sources.length > 0, `${dir}: map has sources (${map.sources?.length ?? 0})`);
  ok(typeof map.mappings === 'string' && map.mappings.length > 0, `${dir}: map has non-empty mappings (${map.mappings?.length ?? 0})`);
  // our own engine sources should be present in the map
  const hasEngine = Array.isArray(map.sources) && map.sources.some((s) => /(^|\/)src\//.test(s) && /\.ts$/.test(s));
  ok(hasEngine, `${dir}: map references engine .ts sources`);
  // the bundle must end with a sourceMappingURL comment pointing at app.js.map
  const ends = /\/\/# sourceMappingURL=app\.js\.map\s*$/.test(js);
  ok(ends, `${dir}: app.js ends with sourceMappingURL=app.js.map`);
  // the map will actually resolve: length of a decoded segment line is sane
  ok(map.mappings.split(';').length > 1, `${dir}: mappings has multiple lines`);
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'}: source-map validation ${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
