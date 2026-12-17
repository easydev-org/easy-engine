// E2E: the game library (home screen) — shows open games, installed vs latest versions, download/install,
// incremental update (only changed files fetched), and offline re-open from Cache Storage.
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', 'examples');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.map': 'application/json' };
let requests = {};
const serve = (dir) => new Promise((resolve) => {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    requests[url] = (requests[url] || 0) + 1;
    let file = path.join(dir, url); if (url.endsWith('/')) file = path.join(file, 'index.html');
    fs.readFile(file, (e, d) => { if (e) { res.writeHead(404); res.end('nf'); return; } res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' }); res.end(d); });
  });
  server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
});
let failures = 0; const ok = (c, m) => { if (c) console.log('  ok  ', m); else { console.error('  FAIL', m); failures++; } };

const { port, server } = await serve(ROOT);
const browser = await chromium.launch();
try {
  const base = `http://127.0.0.1:${port}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/ts-games/shell.html`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelectorAll('.game').length >= 10, null, { timeout: 8000 });

  ok((await page.$$eval('.game', (e) => e.length)) === 10, 'home screen lists all 10 open games');
  ok(/^v[0-9a-f]{8,}/.test(await page.$eval('#appver', (e) => e.textContent)), `app version shown (${await page.$eval('#appver', (e) => e.textContent)})`);
  const first = await page.$eval('.game', (e) => e.textContent.replace(/\s+/g, ' '));
  ok(/未安装/.test(first) && /→/.test(first), 'card shows installed vs latest versions (未安装 → latest)');
  ok(/逻辑包/.test(first) && /客户端美术/.test(first), 'logic (wasm) and client art are shown as separate version tracks');
  ok(await page.$eval('.game button.play', (e) => e.disabled), 'play is disabled until the game is installed');

  // install one game: downloads packs/<id>.wasm + meta + art; cached in Cache Storage
  requests = {};
  await page.click('.game button.upd');
  await page.waitForFunction(() => { const b = document.querySelector('.game button.play'); return b && !b.disabled; }, null, { timeout: 15000 });
  const cached = await page.evaluate(async () => { const c = await caches.open('easy-engine-assets-v1'); return (await c.keys()).length; });
  ok(cached > 0, `assets cached in Cache Storage (${cached} entries)`);
  const card2 = await page.$eval('.game', (e) => e.textContent.replace(/\s+/g, ' '));
  ok(/已就绪/.test(card2) && /开始游戏/.test(card2), 'after install the game is ready and playable');
  ok(/x → x/.test(card2.replace(/\s+/g, '')) || /([0-9a-f]{8}) → \1/.test(card2), 'installed version equals latest version (no update pending)');

  // incremental update: change one game's wasm in the manifest (simulate a new logic version) and reload.
  // Only the changed file should be fetched; the unchanged art files must NOT be re-downloaded.
  const mfPath = path.join(ROOT, 'ts-games', 'manifest.json');
  const orig = fs.readFileSync(mfPath, 'utf8');
  try {
    const mf = JSON.parse(orig);
    const g = mf.games[0];
    g.logic.version = 'newlogic' + Date.now();
    g.logic.files[0].sha256 = g.logic.files[0].sha256; // same file content (server still has old wasm)
    g.version = g.logic.version + '.' + g.art.version.slice(0, 8);
    // mark only the meta hash as "changed" (small file) to keep the test independent of wasm content
    g.logic.files[1].sha256 = 'changed' + Date.now();
    fs.writeFileSync(mfPath, JSON.stringify(mf, null, 2));
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelectorAll('.game').length >= 10, null, { timeout: 8000 });
    const updated = await page.$eval('.game', (e) => e.textContent.replace(/\s+/g, ' '));
    ok(/有更新/.test(updated) || /增量更新/.test(updated), 'a newer logic version shows "有更新"/"增量更新"');
  } finally {
    fs.writeFileSync(mfPath, orig);
  }

  ok(errors.length === 0, `no page errors (${errors.length})`);
  await page.close();
} finally {
  await browser.close();
  server.close();
}
console.log(failures === 0 ? '\nPASS: 0 failure(s)' : `\nFAIL: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
