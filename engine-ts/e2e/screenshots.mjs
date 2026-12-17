// Capture a screenshot of the generic renderer for ALL 10 games (running each .wasm pack locally).
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', 'examples');
const OUT = path.resolve(__dirname, '..', '..', '..', 'screenshots');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.map': 'application/json' };
const serve = (dir) => new Promise((resolve) => {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    let file = path.join(dir, url); if (url.endsWith('/')) file = path.join(file, 'index.html');
    fs.readFile(file, (e, d) => { if (e) { res.writeHead(404); res.end('nf'); return; } res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' }); res.end(d); });
  });
  server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
});

const games = [
  ['blackjack', 1], ['uno', 2], ['gofish', 2], ['loveletter', 2], ['doudizhu', 3],
  ['holdem', 2], ['werewolf', 6], ['autochess', 2], ['hearthstone', 2], ['sanguosha', 4], ['gomoku', 2], ['reversi', 2], ['connect4', 2], ['xiangqi', 2], ['chess', 2],
];
fs.mkdirSync(OUT, { recursive: true });
const { port, server } = await serve(ROOT);
const browser = await chromium.launch();
try {
  for (const [id, seats] of games) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const url = `http://127.0.0.1:${port}/ts-games/games.html?pack=./packs/${id}.wasm&seat=0&seats=${seats}`;
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__game && window.__game.view && window.__game.local === true, null, { timeout: 8000 });
    // let layout settle, then screenshot the whole page
    await page.waitForTimeout(250);
    const file = path.join(OUT, `${id}.png`);
    await page.screenshot({ path: file });
    const units = await page.evaluate(() => document.querySelectorAll('.unit').length);
    console.log(`  ${id.padEnd(11)} -> screenshots/${id}.png  (${units} units, ${errors.length} errors)`);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log('done:', OUT);
