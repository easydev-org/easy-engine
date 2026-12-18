import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', 'examples');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const serve = (dir) => new Promise((resolve) => {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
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
  {
    console.log('\n[app shell]');
    const page = await browser.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${base}/ts-games/shell.html`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelectorAll('.game').length >= 10, null, { timeout: 8000 });
    const n = await page.$$eval('.game', (els) => els.length);
    ok(n === 15, `shell lists all 15 games (${n})`);
    const before = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
    await page.selectOption('#theme', 'light-paper');
    const after = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
    ok(before !== after && after === '#f6f1e7', `theme pack applied (--bg ${before} -> ${after})`);
    await page.click('#host');
    await page.waitForSelector('#qr svg path', { timeout: 4000 });
    const qrPaths = await page.$$eval('#qr svg path', (p) => p.length);
    ok(qrPaths > 0, `LAN host shows a scannable QR (path count ${qrPaths})`);
    ok(errors.length === 0, `shell: no console errors (${errors.length})`);
    await page.goto(`${base}/ts-games/shell.html`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.game');
    // tile -> lobby modal -> create/join the room -> game page
    await page.click('.game button.play');
    await page.waitForSelector('#lobby:not(.hidden)', { timeout: 4000 });
    await Promise.all([page.waitForNavigation({ timeout: 5000 }), page.click('#lobbyOnline')]);
    const nav = page.url();
    ok(/room\.html\?.*game=blackjack/.test(nav), `clicking a game opens the lobby then the standalone room screen (${nav})`);
    // room screen: wait for players (full table) before entering the game
    await page.waitForFunction(() => document.querySelectorAll('#seats .seat-chip').length >= 1, null, { timeout: 8000 });
    ok((await page.locator('#startBtn').count()) === 1 && await page.locator('#startBtn').isDisabled(), 'room screen requires a full table before starting');
    await page.close();
  }
  {
    console.log('\n[themed games page]');
    const page = await browser.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${base}/ts-games/games.html?pack=./packs/uno.wasm&seat=0&seats=2&theme=light-paper`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__game && window.__game.view && window.__game.local === true, null, { timeout: 8000 });
    const bg = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
    ok(bg === '#f6f1e7', `games.html honors ?theme= (--bg=${bg})`);
    ok(errors.length === 0, `themed games page: no console errors (${errors.length})`);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failures === 0 ? '\nPASS: 0 failure(s)' : `\nFAIL: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
