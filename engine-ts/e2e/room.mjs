// E2E: standalone room screen (room.html), full-table rule, matchmaking queue, local room.
import http from 'node:http'; import path from 'node:path'; import fs from 'node:fs'; import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright'; import { spawn } from 'node:child_process';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', 'examples');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const srv = http.createServer((req, res) => { const url = decodeURIComponent((req.url || '/').split('?')[0]); const f = path.join(ROOT, url); fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(d); }); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
let failures = 0; const ok = (c, m) => { if (c) console.log('  ok  ', m); else { console.error('  FAIL', m); failures++; } };
try {
  const launched = (() => { return { port: 0 }; })();
  void launched;
  const port = 20000 + Math.floor(Math.random() * 30000);
  const server = spawn(process.execPath, ['dist/server/games-server.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT: String(port), GAMES_STATIC_DIR: path.join(ROOT, 'ts-games') }, stdio: ['ignore', 'pipe', 'pipe'] });
  let up = false; server.stdout.on('data', (d) => { if (d.toString().includes('games server on')) up = true; });
  for (let i = 0; i < 40 && !up; i++) await new Promise((r) => setTimeout(r, 100));
  try {
    const srvParam = encodeURIComponent(`ws://127.0.0.1:${port}/`);
    // ---- standalone room screen: wait until full, then auto-enter the game ----
    {
      const room = 'room-e2e-' + Math.random().toString(36).slice(2, 6);
      const A = await browser.newPage({ viewport: { width: 1280, height: 860 } });
      const errsA = []; A.on('pageerror', (e) => errsA.push(String(e)));
      await A.goto(`http://127.0.0.1:${port}/room.html?game=gofish&seats=2&room=${room}&server=${srvParam}`, { waitUntil: 'networkidle' });
      await A.waitForFunction(() => document.querySelectorAll('#seats .seat-chip').length === 2, null, { timeout: 8000 });
      ok(await A.locator('#startBtn').isDisabled() && /等待玩家/.test(await A.textContent('#status')), 'room page: 1/2 joined -> start is disabled (must fill the table)');
      ok((await A.$eval('#code', (e) => e.textContent)) === room && (await A.locator('#invite input').inputValue()).includes('room=' + room), 'room page shows the room code and an invite link');
      const B = await browser.newPage({ viewport: { width: 1280, height: 860 } });
      const errsB = []; B.on('pageerror', (e) => errsB.push(String(e)));
      await B.goto(`http://127.0.0.1:${port}/room.html?game=gofish&seats=2&room=${room}&server=${srvParam}`, { waitUntil: 'networkidle' });
      await A.waitForFunction(() => /人齐了/.test(document.querySelector('#status').textContent), null, { timeout: 6000 });
      await A.waitForURL(/games\.html/, { timeout: 8000 });
      await A.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
      await B.waitForURL(/games\.html/, { timeout: 8000 });
      await B.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
      const va = await A.evaluate(() => ({ you: window.__game.view.you, seats: window.__game.view.seats.length }));
      const vb = await B.evaluate(() => ({ you: window.__game.view.you, seats: window.__game.view.seats.length }));
      ok(va.you === 0 && vb.you === 1 && va.seats === 2, `room full -> both players enter the game (seats ${va.you}/${vb.you})`);
      ok(errsA.length === 0 && errsB.length === 0, `room flow: no page errors (${errsA.length + errsB.length})`);
      await A.close(); await B.close();
    }
    // ---- host adds an AI seat from the room screen; full table starts; invite link present ----
    {
      const room = 'room-ai-' + Math.random().toString(36).slice(2, 6);
      const H = await browser.newPage({ viewport: { width: 1280, height: 860 } });
      const errs = []; H.on('pageerror', (e) => errs.push(String(e)));
      await H.goto(`http://127.0.0.1:${port}/room.html?game=gomoku&seats=2&room=${room}&server=${srvParam}&create=1`, { waitUntil: 'networkidle' });
      await H.waitForFunction(() => document.querySelectorAll('#seats .seat-chip').length === 2, null, { timeout: 8000 });
      ok((await H.locator('#inviteInput').inputValue()).includes('room=' + room), 'room screen shows a copyable invite link');
      ok(await H.locator('#seats .seat-chip.add-ai').count() === 1, 'host sees the empty seat as “add AI”');
      await H.locator('#seats .seat-chip.add-ai').click();
      await H.waitForFunction(() => document.querySelectorAll('#seats .seat-chip.bot').length === 1, null, { timeout: 6000 });
      ok(/AI/.test(await H.textContent('#seats')), 'host added an AI seat (roster shows AI)');
      await H.waitForURL(/games\.html/, { timeout: 8000 });
      await H.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
      const you = await H.evaluate(() => window.__game.view.you);
      ok(you === 0, 'table full with AI -> host enters the game');
      ok(errs.length === 0, 'host add-AI flow: no page errors');
      await H.close();
    }
    // ---- single-player vs AI: room.html?mode=ai starts immediately with AI seats ----
    {
      const A = await browser.newPage({ viewport: { width: 1280, height: 860 } });
      const errs = []; A.on('pageerror', (e) => errs.push(String(e)));
      await A.goto(`http://127.0.0.1:${port}/room.html?mode=ai&game=loveletter&seats=2`, { waitUntil: 'networkidle' });
      await A.waitForURL(/games\.html/, { timeout: 8000 });
      await A.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
      const info = await A.evaluate(() => ({ you: window.__game.view.you, bots: window.__game.bots, ai: window.__game.aiMode }));
      ok(info.you === 0 && info.ai === true && info.bots[1] === 'heuristic', 'single-player mode fills the other seats with heuristic AI');
      ok(errs.length === 0, 'single-player flow: no page errors');
      await A.close();
    }
    // ---- matchmaking queue: enough players -> server creates the room and moves them in ----
    {
      const qurl = `http://127.0.0.1:${port}/room.html?game=gomoku&seats=2&match=1&server=${srvParam}`;
      const A = await browser.newPage({ viewport: { width: 1280, height: 860 } });
      const errs = []; A.on('pageerror', (e) => errs.push(String(e)));
      await A.goto(qurl, { waitUntil: 'networkidle' });
      await A.waitForFunction(() => /匹配中/.test(document.querySelector('#status').textContent), null, { timeout: 6000 });
      ok(/1\/2/.test(await A.textContent('#status')), 'matchmaking: first player waits in the queue (1/2)');
      const B = await browser.newPage({ viewport: { width: 1280, height: 860 } });
      await B.goto(qurl, { waitUntil: 'networkidle' });
      await A.waitForURL(/games\.html/, { timeout: 8000 });
      await B.waitForURL(/games\.html/, { timeout: 8000 });
      await A.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
      await B.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
      const ra = new URL(A.url()).searchParams.get('room'), rb = new URL(B.url()).searchParams.get('room');
      ok(ra === rb && /^match-/.test(ra), `matchmaking created one room for both players (${ra})`);
      const ya = await A.evaluate(() => window.__game.view.you), yb = await B.evaluate(() => window.__game.view.you);
      ok(ya === 0 && yb === 1, 'matched players got distinct seats and entered the game');
      ok(errs.length === 0, 'matchmaking: no page errors');
      await A.close(); await B.close();
    }
    // ---- local room page: add players to seats, start only when full ----
    {
      const loc = 'loc-' + Math.random().toString(36).slice(2, 6);
      const C = await browser.newPage({ viewport: { width: 1280, height: 860 } });
      const errs = []; C.on('pageerror', (e) => errs.push(String(e)));
      await C.goto(`http://127.0.0.1:${port}/room.html?mode=local&game=chess&seats=2&room=${loc}`, { waitUntil: 'networkidle' });
      await C.waitForSelector('#seats .seat-chip');
      ok(await C.locator('#startBtn').isDisabled(), 'local room page: start disabled until the table is full');
      C.once('dialog', (d) => d.accept('朋友B'));
      await C.locator('#seats .seat-chip.empty').click();
      await C.waitForFunction(() => /人齐了/.test(document.querySelector('#status').textContent), null, { timeout: 4000 });
      ok(await C.locator('#startBtn').isEnabled(), 'local room full -> start enabled');
      await C.locator('#startBtn').click();
      await C.waitForURL(/games\.html/, { timeout: 6000 });
      await C.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
      const joined = await C.evaluate(() => window.__game.joined);
      ok(joined[0] && joined[1] === '朋友B', `local game starts with both seated players (${JSON.stringify(joined)})`);
      ok(errs.length === 0, 'local room page: no page errors');
      await C.close();
    }
  } finally { server.kill(); }
} finally { await browser.close(); srv.close(); }
console.log(failures === 0 ? '\nPASS: 0 failure(s)' : `\nFAIL: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
