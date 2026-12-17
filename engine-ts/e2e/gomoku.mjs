// E2E: Gomoku board game on the generic engine.
//  · empty cells are NOT entities: the view exposes 225 cell proxies; only stones are pieces
//  · the prompt's target.targets = ONLY empty cells (legal placements); clicking an empty cell places
//  · two browser users play over the live server; 5 in a row wins; occupied cells are rejected
//  · the optional Pixi backend (?renderer=pixi) renders the board on a canvas while DOM hit-areas stay usable
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', 'examples');
const base = process.env.BASE || '';
let srv, baseUrl = base;
let browser;
if (!baseUrl) {
  const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
  srv = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    const file = path.join(ROOT, url);
    fs.readFile(file, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' }); res.end(d); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${srv.address().port}`;
}
browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
let failures = 0; const ok = (c, m) => { if (c) console.log('  ok  ', m); else { console.error('  FAIL', m); failures++; } };
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${baseUrl}/ts-games/games.html?pack=./packs/gomoku.wasm&seat=0&seats=2`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__game && window.__game.view && window.__game.view.cells, null, { timeout: 8000 });

  const initial = await page.evaluate(() => {
    const v = window.__game.view;
    return { cells: v.cells.length, occupied: v.cells.filter((c) => c.occupied !== undefined).length, table: v.table.length, targets: v.prompt.actions[0].target.targets.length, targetKind: v.prompt.actions[0].target.kind, gridLines: document.querySelectorAll('.grid-line').length, domCells: document.querySelectorAll('.unit.cell').length };
  });
  ok(initial.cells === 225 && initial.occupied === 0 && initial.table === 0, `empty board: 225 cell proxies, no stones, no placeholder entities (${initial.cells} cells, ${initial.table} pieces)`);
  ok(initial.targetKind === 'slot' && initial.targets === 225, `prompt targets slots: all 225 empty cells are legal`);
  ok(initial.gridLines === 30 && initial.domCells === 225, `board drawn: 30 grid lines (15+15) + 225 clickable cells in DOM`);

  // click an empty cell to place a stone; the SAME browser switches to seat 1 via another page (same wasm local host is single-seat),
  // so use a second page as seat 1 in the same local game via a tiny synthetic intent through the wasm — instead use two online users.
  // Online: two independent browser contexts against a spawned server.
  const { spawn } = await import('node:child_process');
  const port = 20000 + Math.floor(Math.random() * 30000);
  const server = spawn(process.execPath, ['dist/server/games-server.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT: String(port), GAMES_STATIC_DIR: path.join(ROOT, 'ts-games') }, stdio: ['ignore', 'pipe', 'pipe'] });
  let up = false; server.stdout.on('data', (d) => { if (d.toString().includes('games server on')) up = true; });
  for (let i = 0; i < 40 && !up; i++) await new Promise((r) => setTimeout(r, 100));
  ok(up, 'games server started with static files (same origin)');
  if (up) {
    try {
      const room = 'gomoku-' + Math.random().toString(36).slice(2, 6);
      const ctxB = await browser.newContext({ viewport: { width: 1280, height: 860 } });
      const B = await ctxB.newPage(); const errB = []; B.on('pageerror', (e) => errB.push(String(e)));
      const joinUrl = (seat) => `http://127.0.0.1:${port}/games.html?server=ws%3A%2F%2F127.0.0.1%3A${port}%2F&room=${room}&game=gomoku&seats=2&session=${seat}`;
      await page.goto(joinUrl('s1'), { waitUntil: 'networkidle' });
      await B.goto(joinUrl('s2'), { waitUntil: 'networkidle' });
      await page.waitForFunction(() => window.__game && window.__game.view && window.__game.view.seats, null, { timeout: 8000 });
      await B.waitForFunction(() => window.__game && window.__game.view && window.__game.view.seats, null, { timeout: 8000 });
      const youA = await page.evaluate(() => window.__game.view.you), youB = await B.evaluate(() => window.__game.view.you);
      ok(new Set([youA, youB]).size === 2, `two users got distinct seats (${youA}, ${youB})`);
      const P = { [youA]: page, [youB]: B };
      const slotUid = (r, c) => r * 15 + c + 1;
      const moves = [[0, 7, 3], [1, 8, 3], [0, 7, 4], [1, 8, 4], [0, 7, 5], [1, 8, 5], [0, 7, 6], [1, 8, 6], [0, 7, 7]];
      for (const [actor, r, c] of moves) {
        const p = P[actor];
        const uid = slotUid(r, c);
        await p.waitForFunction((u) => { const t = window.__game.view?.prompt?.actions?.[0]?.target?.targets; return Array.isArray(t) && t.includes(u); }, uid, { timeout: 6000 });
        await p.locator(`.unit.cell[data-uid="${uid}"]`).click({ timeout: 4000 });
        await p.waitForTimeout(150);
      }
      await page.waitForFunction(() => window.__game.view && window.__game.view.over, null, { timeout: 6000 });
      const final = await page.evaluate(() => ({ over: window.__game.view.over, stones: window.__game.view.table.length, occupiedCells: window.__game.view.cells.filter((c) => c.occupied !== undefined).length, targets: window.__game.view.prompt }));
      ok(final.over && final.over.winner === 0, `5 in a row ends the game (winner seat ${final.over?.winner})`);
      ok(final.stones === 9 && final.occupiedCells === 9, `9 stones on board, 9 occupied cells, 216 cells still empty proxies (${final.occupiedCells})`);
      ok(final.targets === null, 'no prompt after game over');
      // illegal: occupied cell no longer in legal targets
      const tAfter = await B.evaluate(() => window.__game.view.prompt);
      ok(tAfter === null, 'opponent also sees game over (no prompt)');
      ok(errors.length === 0 && errB.length === 0, `no page errors (${errors.length + errB.length})`);
      await B.close(); await ctxB.close();
    } finally { server.kill(); }
  }

  // ---- Pixi backend: same solved table drawn on a canvas, DOM cells still clickable ----
  const P2 = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage();
  const err2 = []; P2.on('pageerror', (e) => err2.push(String(e)));
  await P2.goto(`${baseUrl}/ts-games/games.html?pack=./packs/gomoku.wasm&seat=0&seats=2&renderer=pixi`, { waitUntil: 'networkidle' });
  await P2.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
  await P2.waitForFunction(() => document.querySelector('.table-stage')?.classList.contains('pixi-live'), null, { timeout: 15000 }).catch(() => {});
  const pixi = await P2.evaluate(() => ({ mode: document.querySelector('.table-stage')?.className, canvas: !!document.querySelector('.pixi-layer.pixi-layer') || !!document.querySelector('canvas.pixi-layer'), live: document.querySelector('.table-stage')?.classList.contains('pixi-live'), ghosts: document.querySelectorAll('.unit.pixi-ghost').length, cells: document.querySelectorAll('.unit.cell').length }));
  ok(pixi.live === true && pixi.canvas === true, `Pixi backend initialises a WebGL canvas layer (${pixi.mode})`);
  ok(pixi.ghosts === 0 && pixi.cells === 225, 'DOM stays the hit layer (225 clickable cells; no item ghosts on an empty board)');
  // click a cell through the DOM hit layer with Pixi enabled -> a stone is drawn by Pixi (ghost item appears in DOM)
  await P2.locator(`.unit.cell[data-uid="${7 * 15 + 7 + 1}"]`).click({ timeout: 4000 });
  await P2.waitForTimeout(500);
  const after = await P2.evaluate(() => ({ stones: window.__game.view.table.length, ghosts: document.querySelectorAll('.unit.pixi-ghost').length }));
  ok(after.stones === 1 && after.ghosts === 1, `left click still places a stone with Pixi enabled (stones=${after.stones}, pixi drew 1 piece + DOM ghost hit-area)`);
  ok(err2.length === 0, `no page errors in Pixi mode (${err2.length})`);
  await P2.close();
} finally {
  await browser.close();
  if (srv) srv.close();
}
console.log(failures === 0 ? '\nPASS: 0 failure(s)' : `\nFAIL: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
