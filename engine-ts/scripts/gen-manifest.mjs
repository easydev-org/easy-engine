#!/usr/bin/env node
// Generate manifest.json for the published demo (examples/ts-games) from the built files:
//   · per game: logic version = sha256 of packs/<id>.wasm (+ meta), files = those files
//               art   version = sha256 of the shared card art bundle (cards/*.png)
//   · also app { version } (sha256 of shell/games/js/html) + top-level art bundle for shared client art
// Versions are CONTENT-ADDRESSED (hash of the files), so any change to a file bumps exactly the version
// that changed and the client can do file-level incremental updates.
// Usage: node scripts/gen-manifest.mjs <demo-dir> <games-catalogue.json-or-.ts-source> [--versions]
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync, statSync as st } from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] || path.resolve('demo');
const catalogPath = process.argv[3];

function sha(buf) { return createHash('sha256').update(buf).digest('hex'); }
function hashOf(file) { return sha(readFileSync(path.join(dir, file))); }
function listFiles(sub, re) {
  const d = path.join(dir, sub);
  if (!existsSync(d)) return [];
  return readdirSync(d).filter((f) => re.test(f)).sort().map((f) => `${sub}/${f}`);
}
function bundleHash(files) { return sha(Buffer.concat(files.map((f) => Buffer.from(f + ':' + hashOf(f) + ';')))).slice(0, 16); }

// game catalogue: [{id,title,minSeats,maxSeats}]
let games = [];
if (catalogPath) games = JSON.parse(readFileSync(catalogPath, 'utf8'));
else {
  // fallback: read meta json files in packs/
  const pdir = path.join(dir, 'packs');
  if (existsSync(pdir)) for (const f of readdirSync(pdir)) if (f.endsWith('.meta.json')) { const m = JSON.parse(readFileSync(path.join(pdir, f), 'utf8')); games.push({ id: m.id, title: m.title, minSeats: m.minSeats, maxSeats: m.maxSeats }); }
}

// shared client art: cards/*.png + themes/*.json
const artFiles = [...listFiles('cards', /\.png$/), ...listFiles('themes', /\.json$/)];
const artVersion = bundleHash(artFiles);
const artObjectFiles = artFiles.map((p) => ({ path: p, sha256: hashOf(p), bytes: st(path.join(dir, p)).size }));
const art = { version: artVersion, files: artObjectFiles };

const appFiles = ['shell.html', 'games.html', 'room.html', 'games-ui.js', 'room.js', 'app-shell.js', 'theme.js', 'sw.js', 'manifest.webmanifest'].filter((f) => existsSync(path.join(dir, f)));
const appVersion = bundleHash(appFiles);

const out = { app: { version: appVersion }, art, games: [] };
for (const g of games) {
  const wasm = `packs/${g.id}.wasm`; const meta = `packs/${g.id}.meta.json`;
  const logicFiles = [wasm, meta].filter((f) => existsSync(path.join(dir, f)));
  if (logicFiles.length === 0) continue; // not shipped
  const logicVersion = bundleHash(logicFiles);
  out.games.push({
    id: g.id, title: g.title, minSeats: g.minSeats, maxSeats: g.maxSeats,
    version: `${logicVersion}.${artVersion.slice(0, 8)}`,
    logic: { version: logicVersion, files: logicFiles.map((p) => ({ path: p, sha256: hashOf(p), bytes: st(path.join(dir, p)).size })) },
    art: { version: artVersion, files: artObjectFiles },
  });
}
writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(out, null, 2));
console.log(`manifest.json: app=${appVersion} art=${artVersion} games=${out.games.length} (${artObjectFiles.length} art files)`);
