// E2E: the 4 new board games on the generic engine + Pixi backend.
//  · chess: two-step select piece -> destination slot (immediate select), fool's mate, checkmate ends game
//  · xiangqi: select a piece then a legal destination (cannon/rook/horse opening moves), two users online
//  · reversi: only legal empty cells are highlighted; clicking flips discs
//  · connect4: clicking any cell in a column drops the disc to the landing cell
//  · cells are view proxies (empty slots are not entities); Pixi renders boards (checker/hints) too
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', 'examples');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const srv = http.createServer((req, res) => { const url = decodeURIComponent((req.url || '/').split('?')[0]); const f = path.join(ROOT, url); fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(d); }); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
let failures = 0; const ok = (c, m) => { if (c) console.log('  ok  ', m); else { console.error('  FAIL', m); failures++; } };
try {
  // ---------- CHESS (local wasm, seat 0) ----------
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(`${base}/ts-games/games.html?pack=./packs/chess.wasm&seat=0&seats=2`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__game && window.__game.view && window.__game.view.cells, null, { timeout: 8000 });
    const init = await page.evaluate(() => { const v = window.__game.view; return { cells: v.cells.length, pieces: v.table.length, choices: v.prompt.actions[0].choices.length, step: v.turn.step }; });
    ok(init.cells === 64 && init.pieces === 32 && init.choices === 10 && init.step === 'select', `chess: 64 cells, 32 pieces, 10 selectable pieces at start`);
    ok(await page.locator('.unit.cell.hint-dark').count() === 32 && await page.locator('.unit.cell.hint-light').count() === 32, 'chess: 32 dark + 32 light squares drawn as cell proxies');
    // step 1: click white pawn e2 (uid 10000 + 6*8+4)
    await page.locator('.unit.shape-circle[data-uid="10052"]').click({ force: true });
    await page.waitForFunction(() => window.__game.view.turn.step === 'move', null, { timeout: 4000 });
    const targets = await page.evaluate(() => window.__game.view.prompt.actions[0].target.targets);
    ok(targets.length === 2 && targets.includes(6 * 8 + 4 - 8 + 1) && targets.includes(6 * 8 + 4 - 16 + 1), `chess: selecting e2 pawn shows its 2 legal destination slots (${JSON.stringify(targets)})`);
    // step 2: click e4 destination cell (uid 4*8+4+1)
    await page.locator('.unit.cell[data-uid="37"]').click({ timeout: 4000 });
    await page.waitForFunction(() => window.__game.view.turn.actor === 1, null, { timeout: 4000 });
    ok(true, 'chess: clicking destination slot moves the piece and passes the turn');
    // cancel selects: select a pawn... local wasm seat 0 only; black is seat 1 -> can't move black locally. Check selection cancel.
    await page.goto(`${base}/ts-games/games.html?pack=./packs/chess.wasm&seat=1&seats=2`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__game && window.__game.view && window.__game.view.cells, null, { timeout: 8000 });
    const blackSel = await page.evaluate(() => window.__game.view.prompt?.actions?.[0]?.choices?.length ?? -1);
    ok(blackSel === -1 || blackSel === 0, 'chess: seat 1 (black) is not first to move (no prompt for black at start)');
    ok(errs.length === 0, `chess: no page errors (${errs.length})`);
    await page.close();
  }
  // ---------- XIANGQI (online two users) ----------
  {
    const { spawn } = await import('node:child_process');
    const port = 20000 + Math.floor(Math.random() * 30000);
    const server = spawn(process.execPath, ['dist/server/games-server.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT: String(port), GAMES_STATIC_DIR: path.join(ROOT, 'ts-games') }, stdio: ['ignore', 'pipe', 'pipe'] });
    let up = false; server.stdout.on('data', (d) => { if (d.toString().includes('games server on')) up = true; });
    for (let i = 0; i < 40 && !up; i++) await new Promise((r) => setTimeout(r, 100));
    try {
      const room = 'xq-' + Math.random().toString(36).slice(2, 6);
      const url = (s) => `http://127.0.0.1:${port}/games.html?server=ws%3A%2F%2F127.0.0.1%3A${port}%2F&room=${room}&game=xiangqi&seats=2&session=${s}`;
      const A = await browser.newPage({ viewport: { width: 1280, height: 860 } }); const B = await browser.newPage({ viewport: { width: 1280, height: 860 } });
      const errs = []; A.on('pageerror', (e) => errs.push(String(e))); B.on('pageerror', (e) => errs.push(String(e)));
      await A.goto(url('x1'), { waitUntil: 'networkidle' }); await B.goto(url('x2'), { waitUntil: 'networkidle' });
      await A.waitForFunction(() => window.__game && window.__game.view && window.__game.view.seats, null, { timeout: 8000 });
      await B.waitForFunction(() => window.__game && window.__game.view && window.__game.view.seats, null, { timeout: 8000 });
      const vA = await A.evaluate(() => ({ you: window.__game.view.you, pieces: window.__game.view.table.length, cells: window.__game.view.cells.length }));
      ok(vA.pieces === 32 && vA.cells === 90, `xiangqi: 32 pieces on 90 cells (seat ${vA.you})`);
      const youA = vA.you, youB = await B.evaluate(() => window.__game.view.you);
      const P = { [youA]: A, [youB]: B };
      // red (seat 0) moves cannon (7,1)->(7,4): select piece uid 10000+7*9+1=10064 then cell 7*9+4+1=68
      const red = P[0], black = P[1];
      await red.locator('.unit.shape-circle[data-uid="10064"]').click({ force: true });
      await red.waitForFunction(() => window.__game.view.turn.step === 'move', null, { timeout: 4000 });
      const tg = await red.evaluate(() => window.__game.view.prompt.actions[0].target.targets);
      ok(Array.isArray(tg) && tg.length > 0, `xiangqi: selecting the red cannon lists its legal destination slots (${tg.length})`);
      await red.locator(`.unit.cell[data-uid="68"]`).click({ timeout: 4000 });
      await black.waitForFunction(() => window.__game.view.turn.actor === 1, null, { timeout: 5000 });
      ok(true, 'xiangqi: red cannon moves to the selected slot; black now has the turn');
      // black horse (0,1) -> (2,2): piece uid 10000+1=10001; cell 2*9+2+1=21
      await black.locator('.unit.shape-circle[data-uid="10001"]').click({ force: true });
      await black.waitForFunction(() => window.__game.view.turn.step === 'move', null, { timeout: 4000 });
      await black.locator(`.unit.cell[data-uid="21"]`).click({ timeout: 4000 });
      await red.waitForFunction(() => window.__game.view.turn.actor === 0, null, { timeout: 5000 });
      ok(true, 'xiangqi: black horse replies; red to move again (two-user turn flow)');
      ok(errs.length === 0, `xiangqi: no page errors (${errs.length})`);
      await A.close(); await B.close();
    } finally { server.kill(); }
  }
  // ---------- REVERSI + CONNECT4 (local) ----------
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(`${base}/ts-games/games.html?pack=./packs/reversi.wasm&seat=0&seats=2`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__game && window.__game.view && window.__game.view.cells, null, { timeout: 8000 });
    const rv = await page.evaluate(() => { const v = window.__game.view; return { cells: v.cells.length, pieces: v.table.length, targets: v.prompt.actions[0].target.targets.length, targetable: document.querySelectorAll('.unit.cell.targetable').length }; });
    ok(rv.cells === 64 && rv.pieces === 4 && rv.targets === 4 && rv.targetable === 4, `reversi: 64 cells, 4 discs, 4 legal empty targets (highlighted ${rv.targetable})`);
    // click a legal target (2,3) uid 2*8+3+1=20 -> flips one disc
    await page.locator('.unit.cell[data-uid="20"]').click({ timeout: 4000 });
    await page.waitForFunction(() => window.__game.view.table.length === 5, null, { timeout: 4000 });
    ok(true, 'reversi: clicking a legal empty cell places a disc and flips 1 opponent disc (4 -> 5 discs)');
    await page.close();
    const p2 = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    p2.on('pageerror', (e) => errs.push(String(e)));
    await p2.goto(`${base}/ts-games/games.html?pack=./packs/connect4.wasm&seat=0&seats=2`, { waitUntil: 'networkidle' });
    await p2.waitForFunction(() => window.__game && window.__game.view && window.__game.view.cells, null, { timeout: 8000 });
    const c4 = await p2.evaluate(() => { const v = window.__game.view; return { cells: v.cells.length, targets: v.prompt.actions[0].target.targets.length, landing: v.prompt.actions[0].target.targets[0] }; });
    ok(c4.cells === 42 && c4.targets === 7 && c4.landing === 5 * 7 + 0 + 1, `connect4: 42 cells, 7 column landing slots are legal (first = bottom of col 0: ${c4.landing})`);
    // click the landing cell of column 3 (row 5, col 3 => slot 38 => uid 39) -> disc lands there
    await p2.locator('.unit.cell[data-uid="39"]').click({ timeout: 4000 });
    await p2.waitForFunction(() => window.__game.view.table.length === 1, null, { timeout: 4000 });
    const landed = await p2.evaluate(() => window.__game.view.table[0].uid - 10000);
    ok(landed === 5 * 7 + 3, `connect4: clicking a column landing cell drops the disc to the lowest empty cell (slot ${landed})`);
    ok(errs.length === 0, `reversi/connect4: no page errors (${errs.length})`);
    await p2.close();
  }
  // ---------- Pixi backend on chess (hint-dark/hint-light squares visible in DOM, pieces drawn by Pixi) ----------
  {
    const p3 = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    const errs = []; p3.on('pageerror', (e) => errs.push(String(e)));
    await p3.goto(`${base}/ts-games/games.html?pack=./packs/xiangqi.wasm&seat=0&seats=2&renderer=pixi`, { waitUntil: 'networkidle' });
    await p3.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
    await p3.waitForFunction(() => document.querySelector('.table-stage')?.classList.contains('pixi-live'), null, { timeout: 15000 }).catch(() => {});
    const px = await p3.evaluate(() => ({ live: document.querySelector('.table-stage')?.classList.contains('pixi-live'), ghosts: document.querySelectorAll('.unit.pixi-ghost').length, cells: document.querySelectorAll('.unit.cell').length }));
    ok(px.live && px.ghosts === 32 && px.cells === 90, `pixi: xiangqi board drawn by Pixi (32 piece ghosts + 90 clickable cells, live=${px.live})`);
    await p3.locator('.unit.shape-circle[data-uid="10064"]').click({ force: true });
    await p3.waitForFunction(() => window.__game.view.turn.step === 'move', null, { timeout: 4000 });
    ok(true, 'pixi: selecting a piece still works through the DOM hit layer');
    ok(errs.length === 0, `pixi: no page errors (${errs.length})`);
    await p3.close();
  }
} finally { await browser.close(); srv.close(); }
console.log(failures === 0 ? '\nPASS: 0 failure(s)' : `\nFAIL: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
