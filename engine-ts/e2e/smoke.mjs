// End-to-end smoke test for the CARD-GAME PRODUCT only: serves examples/, then in headless Chromium:
//   - the app shell lists 10 games, theme packs apply, the LAN QR renders
//   - the 10-game multiplayer client + authoritative server (two clients, real intents)
//   - a single .wasm pack runs as the local authority for several games
// Every page must produce ZERO console/page errors.
// Run: node e2e/smoke.mjs   (after `npx playwright install chromium`)
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', 'examples');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };

function serve(dir) {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    let file = path.join(dir, url);
    if (url.endsWith('/')) file = path.join(file, 'index.html');
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

let failures = 0;
function ok(cond, msg) { if (cond) console.log('  ok  ', msg); else { console.error('  FAIL', msg); failures++; } }

async function spawnServer(script, env = {}, readyText = 'server on', attempts = 12) {
  for (let i = 0; i < attempts; i++) {
    const port = 20000 + Math.floor(Math.random() * 40000);
    const srv = spawn(process.execPath, [script], { env: { ...process.env, ...env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    srv.stderr.on('data', (d) => { err += d.toString(); });
    const up = await new Promise((res) => {
      srv.stdout.on('data', (d) => { if (d.toString().includes(readyText)) res(true); });
      srv.on('exit', () => res(false));
      setTimeout(() => res(false), 4000);
    });
    if (up) return { srv, port, up: true };
    try { srv.kill(); } catch { /* ignore */ }
    if (!/EADDRINUSE/.test(err)) return { srv, port, up: false };
    await new Promise((r) => setTimeout(r, 120 + Math.floor(Math.random() * 200)));
  }
  return { srv: null, port: 0, up: false };
}

async function loadDemo(browser, base, rel, wantGlobal) {
  const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() !== 'error') return; const t = m.text(); if (/favicon\.ico/.test(t)) return; errors.push(t); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/${rel}`, { waitUntil: 'networkidle' });
  if (wantGlobal) await page.waitForFunction((g) => window[g] !== undefined, wantGlobal, { timeout: 10000 }).catch(() => {});
  return { page, errors };
}

const { server, port } = await serve(ROOT);
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launch();
try {
  // ---- APP SHELL: 10 games, theme packs, LAN QR ----
  {
    console.log('\n[app shell]');
    const { page, errors } = await loadDemo(browser, base, 'ts-games/shell.html');
    await page.waitForFunction(() => document.querySelectorAll('.game').length >= 10, null, { timeout: 8000 });
    ok((await page.$$eval('.game', (els) => els.length)) === 11, 'shell lists all 11 games');
    const before = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
    await page.selectOption('#theme', 'light-paper');
    const after = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
    ok(before !== after && after === '#f6f1e7', `theme pack applied (--bg ${before} -> ${after})`);
    await page.click('#host');
    await page.waitForSelector('#qr svg', { timeout: 4000 });
    ok((await page.$$eval('#qr svg', (s) => s.length)) > 0, 'LAN host renders a scannable QR');
    ok(errors.length === 0, `shell: no console errors (${errors.length})`);
    await page.close();
  }

  // ---- 10-GAME generic client + authoritative server (multiplayer) ----
  {
    console.log('\n[games: multiplayer client + server]');
    const launched = await spawnServer('dist/server/games-server.js', {}, 'games server on');
    if (!launched.up) ok(false, 'games server failed to start');
    else {
      const srv = launched.port; const P = `ws://127.0.0.1:${srv}/`;
      try {
        // blackjack: two clients, seats 0/1, an intent applied by the authority
        const room = `bj-${Date.now() % 100000}`;
        const A = await loadDemo(browser, base, `ts-games/games.html?game=blackjack&room=${room}&server=${P}`, '__game');
        await A.page.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
        const vA = await A.page.evaluate(() => window.__game.view);
        ok(vA.game === 'blackjack' && vA.you === 0, `client A joined blackjack as seat 0 (${vA.game})`);
        const B = await loadDemo(browser, base, `ts-games/games.html?game=blackjack&room=${room}&server=${P}`, '__game');
        await B.page.waitForFunction(() => window.__game && window.__game.view && window.__game.view.seats.length >= 2, null, { timeout: 8000 });
        ok((await B.page.evaluate(() => window.__game.view)).you === 1, 'client B got seat 1 (multiplayer)');
        await A.page.evaluate(() => window.__game.send({ type: 'intent', msg: { type: 'stand' } }));
        await A.page.waitForTimeout(300);
        ok(A.errors.length === 0 && B.errors.length === 0, `blackjack no console errors (${A.errors.length}/${B.errors.length})`);
        await A.page.close(); await B.page.close();

        // doudizhu: 3 seats + bidding phase end-to-end
        const droom = `ddz-${Date.now() % 100000}`;
        const D1 = await loadDemo(browser, base, `ts-games/games.html?game=doudizhu&room=${droom}&server=${P}`, '__game');
        await D1.page.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
        const D2 = await loadDemo(browser, base, `ts-games/games.html?game=doudizhu&room=${droom}&server=${P}`, '__game');
        const D3 = await loadDemo(browser, base, `ts-games/games.html?game=doudizhu&room=${droom}&server=${P}`, '__game');
        await D3.page.waitForFunction(() => window.__game && window.__game.view && window.__game.view.seats.length >= 3, null, { timeout: 8000 });
        const dv = await D3.page.evaluate(() => window.__game.view);
        ok(dv.game === 'doudizhu' && dv.seats.length === 3, `doudizhu: 3 seats (${dv.game})`);
        ok(/叫地主/.test(dv.turn.step), `doudizhu starts in bidding (${dv.turn.step})`);
        await D1.page.evaluate(() => window.__game.send({ type: 'intent', msg: { type: 'bid3' } }));
        await D3.page.waitForFunction(() => window.__game.view.turn.step === '出牌', null, { timeout: 6000 });
        ok(true, 'doudizhu bidding completed -> play phase');
        ok(D1.errors.length === 0 && D2.errors.length === 0 && D3.errors.length === 0, 'doudizhu no console errors');
        await D1.page.close(); await D2.page.close(); await D3.page.close();
      } finally { launched.srv && launched.srv.kill(); }
    }
  }

  // ---- WASM PACKS: single .wasm runs as the local authority (localfirst) ----
  {
    console.log('\n[wasm packs: local .wasm authority]');
    const cases = [
      { url: 'ts-games/games.html?pack=./packs/blackjack.wasm&seat=0&seats=1', game: 'blackjack', seats: 1 },
      { url: 'ts-games/games.html?pack=./packs/doudizhu.wasm&seat=0&seats=3', game: 'doudizhu', seats: 3 },
      { url: 'ts-games/games.html?pack=./packs/werewolf.wasm&seat=0&seats=6', game: 'werewolf', seats: 6 },
      { url: 'ts-games/games.html?pack=./packs/hearthstone.wasm&seat=0&seats=2', game: 'hearthstone', seats: 2 },
    ];
    for (const c of cases) {
      const { page, errors } = await loadDemo(browser, base, c.url, '__game');
      await page.waitForFunction(() => window.__game && window.__game.view && window.__game.local === true, null, { timeout: 8000 });
      const v = await page.evaluate(() => window.__game.view);
      ok(v.game === c.game && v.seats.length === c.seats, `browser runs ${c.game}.wasm locally (${v.seats.length} seats)`);
      ok(errors.length === 0, `${c.game}.wasm: no console errors (${errors.length})`);
      await page.close();
    }
    // blackjack pack drives to game-over via a binary/local intent
    {
      const { page, errors } = await loadDemo(browser, base, 'ts-games/games.html?pack=./packs/blackjack.wasm&seat=0&seats=1', '__game');
      await page.waitForFunction(() => window.__game && window.__game.view && window.__game.local === true, null, { timeout: 8000 });
      await page.evaluate(() => window.__game.send({ type: 'stand' }));
      await page.waitForFunction(() => window.__game.view.over != null, null, { timeout: 5000 });
      ok(true, 'blackjack.wasm drove to game over in the browser');
      ok(errors.length === 0, `blackjack.wasm game-over: no console errors (${errors.length})`);
      await page.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failures === 0 ? '\nPASS: 0 failure(s)' : `\nFAIL: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
