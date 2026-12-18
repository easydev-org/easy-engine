// E2E: game library + downloads + rooms + sessions.
//  · clicking "download" installs only CLIENT ART (wasm logic packs are a separate download)
//  · online play is enabled with art only; local play requires the logic pack
//  · clicking a game opens the lobby (create/join a room)
//  · top-bar sessions: several identities, each gets its own seat in the SAME room (friend battle / self-sim)
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', 'examples');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.map': 'application/json' };
const serve = (dir) => new Promise((resolve) => {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    let file = path.join(dir, url); if (url.endsWith('/')) file = path.join(file, 'index.html');
    fs.readFile(file, (e, d) => { if (e) { res.writeHead(404); res.end('nf'); return; } res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' }); res.end(d); });
  });
  server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
});
async function spawnServer(script, env = {}, readyText = 'server on', attempts = 12) {
  for (let i = 0; i < attempts; i++) {
    const port = 20000 + Math.floor(Math.random() * 40000);
    const srv = spawn(process.execPath, [script], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, ...env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = ''; srv.stderr.on('data', (d) => { err += d.toString(); });
    const up = await new Promise((res) => { srv.stdout.on('data', (d) => { if (d.toString().includes(readyText)) res(true); }); srv.on('exit', () => res(false)); setTimeout(() => res(false), 4000); });
    if (up) return { srv, port, up: true };
    try { srv.kill(); } catch { /* */ }
    if (!/EADDRINUSE/.test(err)) return { srv, port, up: false };
    await new Promise((r) => setTimeout(r, 120));
  }
  return { srv: null, port: 0, up: false };
}
let failures = 0; const ok = (c, m) => { if (c) console.log('  ok  ', m); else { console.error('  FAIL', m); failures++; } };

const { port, server } = await serve(ROOT);
const browser = await chromium.launch();
try {
  const base = `http://127.0.0.1:${port}`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/ts-games/shell.html`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelectorAll('.game').length >= 10, null, { timeout: 8000 });

  ok((await page.$$eval('.game', (e) => e.length)) === 15, 'home screen lists all 15 open games');
  const card0 = await page.$eval('.game', (e) => e.textContent.replace(/\s+/g, ' '));
  ok(/下载并开始/.test(card0) && !/下载逻辑包/.test(card0), 'each game has ONE entry point (no separate logic download button)');
  ok(/\d+(\.\d+)? KB/.test(card0), 'tile shows the tiny wasm size (KB)');
  ok(!(await page.$eval('.game button.play', (e) => e.disabled)), 'play is clickable before anything is cached');

  // 1) one click downloads BOTH the shared client art AND that game's wasm, then opens the lobby
  const cached0 = await page.evaluate(async () => { const c = await caches.open('easy-engine-assets-v1'); return (await c.keys()).length; });
  ok(cached0 === 0, 'nothing cached before the first click');
  await page.locator('.game button.play').first().click();
  await page.waitForSelector('#lobby:not(.hidden)', { timeout: 25000 });
  const cached = await page.evaluate(async () => { const c = await caches.open('easy-engine-assets-v1'); return [...(await c.keys())].map((r) => new URL(r.url).pathname); });
  ok(cached.some((p) => /\/cards\//.test(p)) && cached.some((p) => /\/packs\/blackjack\.wasm/.test(p)), `one click fetched shared art + the game's wasm (${cached.length} files)`);
  ok(!cached.some((p) => /\/packs\/(?!blackjack\.)/.test(p)), 'other games wasm packs are NOT downloaded (lazy per game)');
  ok(!(await page.$eval('.game button.play', (e) => e.disabled)) && /开始游戏/.test(await page.$eval('.game button.play', (e) => e.textContent)), 'tile becomes 开始游戏 after the game is downloaded');
  ok(await page.locator('#artPanel').count() === 0 && await page.locator('#packPanel').count() === 0, 'shared-art panel and local pack loader are removed from the shell');
  // the second game only needs its own tiny wasm (art is already installed)
  const before2 = cached.length;
  await page.click('#lobbyClose');
  await page.locator('.game button.play').nth(1).click();
  await page.waitForSelector('#lobby:not(.hidden)', { timeout: 15000 });
  const cached2 = await page.evaluate(async () => { const c = await caches.open('easy-engine-assets-v1'); return [...(await c.keys())].map((r) => new URL(r.url).pathname); });
  ok(cached2.some((p) => /\/packs\/uno\.wasm/.test(p)) && cached2.filter((p) => /\/cards\//.test(p)).length === cached.filter((p) => /\/cards\//.test(p)).length, `second game reused cached art and fetched only its wasm (${before2} -> ${cached2.length} files)`);
  await page.click('#lobbyClose');

  // 2) click a game -> lobby opens (create/join room)
  await page.locator('.game button.play').first().click();
  await page.waitForSelector('#lobby:not(.hidden)', { timeout: 4000 });
  const roomName = await page.$eval('#lobbyRoom', (e) => e.value);
  ok(/room-/.test(roomName), `clicking a game opens the lobby with a new room name (${roomName})`);

  // 4) sessions: create a second identity, both join the SAME room on the server, each gets its own seat
  const launched = await spawnServer('dist/server/games-server.js', {}, 'games server on');
  if (!launched.up) ok(false, 'games server failed to start');
  else {
    try {
      await page.fill('#server', `ws://127.0.0.1:${launched.port}/`);
      await page.dispatchEvent('#server', 'change');
      await page.fill('#lobbyRoom', 'duo-room');
      // for the seat/session test go straight to the game page (the room screen is covered by e2e/room.mjs)
      const sid = await page.evaluate(() => JSON.parse(localStorage.getItem('easy-engine:sessions')).active);
      await page.goto(`${base}/ts-games/games.html?server=ws%3A%2F%2F127.0.0.1%3A${launched.port}%2F&room=duo-room&game=blackjack&seats=2&session=${sid}`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => window.__game && window.__game.view && window.__game.view.seats, null, { timeout: 8000 });
      const p1 = await page.evaluate(() => ({ you: window.__game.view.you, session: window.__game.session.name, room: new URLSearchParams(location.search).get('room') }));
      ok(p1.you === 0, `first session seated at seat 0 (you=${p1.you}, ${p1.session}, room ${p1.room})`);
      ok(p1.session !== '玩家' && /^[\u4e00-\u9fa5]{2,6}\d{2}$/.test(p1.session), `session name is a random name (${p1.session})`);

      // create a NEW session in the game page's top bar and reconnect -> same room, another seat
      await page.evaluate(() => { window.prompt = () => '朋友A'; });
      await page.click('#sessionbar button');
      await page.waitForFunction(() => window.__game.view.you === 1, null, { timeout: 8000 });
      const p2 = await page.evaluate(() => ({ you: window.__game.view.you, session: window.__game.session.name, seats: window.__game.view.seats.length }));
      ok(p2.you === 1 && p2.session === '朋友A', `second session joined the SAME room at seat 1 (${p2.session})`);

      // switch back to the first session -> seat 0 again (per-session seat tokens)
      const sels = await page.$$eval('#sessionbar select option', (o) => o.map((x) => ({ v: x.value, t: x.textContent })));
      const first = sels.find((s) => s.t !== '朋友A');
      await page.selectOption('#sessionbar select', first.v);
      await page.waitForFunction(() => window.__game.view.you === 0, null, { timeout: 8000 });
      const back = await page.evaluate(() => ({ you: window.__game.view.you, session: window.__game.session.name }));
      ok(back.you === 0 && back.session !== '朋友A', `switching session re-seats that identity at its own seat (${back.session})`);

      // two identities in the same room are both visible as seats
      const seatCount = await page.evaluate(() => window.__game.view.seats.length);
      ok(seatCount >= 2, `same browser holds 2 seats in one room (seats=${seatCount})`);

      // public room roster on the game page (#roommembers) lists every joined person by name
      await page.waitForFunction(() => document.querySelectorAll('#roommembers .member').length >= 2, null, { timeout: 5000 });
      const roster = await page.$$eval('#roommembers .member', (els) => els.map((e) => e.textContent));
      ok(roster.some((t) => /1\. /.test(t)) && roster.some((t) => /朋友A/.test(t)), `in-room public roster shows joined names (${roster.filter((t) => !/空位/.test(t)).join(' | ')})`);

      // public room list (GET /rooms): shell page lists the room with its joined members
      const page2 = await ctx.newPage();
      await page2.goto(`${base}/ts-games/shell.html`, { waitUntil: 'networkidle' });
      await page2.fill('#server', `ws://127.0.0.1:${launched.port}/`);
      await page2.click('#roomsRefresh');
      await page2.waitForFunction(() => document.querySelectorAll('#rooms .room').length >= 1, null, { timeout: 5000 });
      const roomTxt = await page2.$eval('#rooms .room', (e) => e.textContent.replace(/\s+/g, ' '));
      ok(/duo-room/.test(roomTxt) && /朋友A/.test(roomTxt), `public room list shows room + joined people (${roomTxt.slice(0, 120)})`);
      await page2.close();
    } finally { launched.srv && launched.srv.kill(); }
  }
  ok(errors.length === 0, `no page errors (${errors.length})`);
  await page.close();
} finally {
  await browser.close();
  server.close();
}
console.log(failures === 0 ? '\nPASS: 0 failure(s)' : `\nFAIL: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
