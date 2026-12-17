// E2E: settings menu (reconnect / restart / save replay / load replay), local + online replay, fullscreen button.
import http from 'node:http'; import path from 'node:path'; import fs from 'node:fs'; import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', 'examples');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const srv = http.createServer((req, res) => { const url = decodeURIComponent((req.url || '/').split('?')[0]); const f = path.join(ROOT, url); fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(d); }); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
let failures = 0; const ok = (c, m) => { if (c) console.log('  ok  ', m); else { console.error('  FAIL', m); failures++; } };
try {
  // ---- LOCAL ROOM: settings -> save replay -> open replay file -> step ----
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/ts-games/games.html?pack=./packs/chess.wasm&seat=0&seats=2&localroom=1&room=set-e2e`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
  ok(await page.locator('#settingsBtn').count() === 1, 'game bar has a settings (gear) button');
  // make one move (e2-e4)
  await page.locator('.unit.shape-circle[data-uid="10052"]').click({ force: true });
  await page.waitForTimeout(200);
  await page.locator('.unit.cell[data-uid="37"]').click({ timeout: 4000 });
  await page.waitForFunction(() => window.__game.view.turn.actor === 1, null, { timeout: 4000 });
  await page.locator('#settingsBtn').click();
  await page.waitForSelector('#settingsModal', { timeout: 4000 });
  const btns = await page.locator('#settingsModal .settings-actions button').allTextContents();
  ok(btns.some((t) => /重新开始/.test(t)) && btns.some((t) => /保存录像/.test(t)) && btns.some((t) => /打开录像/.test(t)) && btns.some((t) => /全屏/.test(t)), `settings menu lists actions (${btns.join(', ')})`);
  // save replay -> download; contains the 2 intents (select + move)
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), page.locator('#setSaveReplay').click()]);
  const file = await dl.path();
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  ok(data.kind === 'easy-engine-replay' && data.game === 'chess' && data.seats === 2 && data.log.length === 2, `replay saved from local room (${data.log.length} intents, game ${data.game})`);
  // open the replay file via the file input -> replay viewer bar
  await page.locator('#setClose').click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 4000 }), page.locator('#settingsBtn').click().then(() => page.locator('#setLoadReplay').click())]);
  await chooser.setFiles(file);
  await page.waitForSelector('#replayBar', { timeout: 8000 });
  ok(/0\/2/.test(await page.locator('#replayBar .rp-n').textContent()), 'replay viewer opens at step 0/2');
  await page.locator('#rpNext').click(); await page.waitForTimeout(300);
  ok(/1\/2/.test(await page.locator('#replayBar .rp-n').textContent()), 'next step advances the replay (1/2)');
  await page.locator('#rpNext').click(); await page.waitForTimeout(300);
  const after = await page.evaluate(() => ({ step: document.querySelector('#replayBar .rp-n')?.textContent, actor: window.__game.view.turn.actor, moved: window.__game.view.table.some((p) => p.uid === 10000 + 4 * 8 + 4 && p.color === 'white') }));
  ok(/2\/2/.test(after.step) && after.actor === 1 && after.moved, `replay at 2/2 reproduces the move (e2 pawn on e4, black to move)`);
  ok(errors.length === 0, `local settings/replay: no page errors (${errors.length})`);
  await page.close();

  // ---- ONLINE ROOM: gear menu has reconnect; save replay asks the server for the record ----
  {
    const port = 20000 + Math.floor(Math.random() * 30000);
    const server = spawn(process.execPath, ['dist/server/games-server.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT: String(port), GAMES_STATIC_DIR: path.join(ROOT, 'ts-games') }, stdio: ['ignore', 'pipe', 'pipe'] });
    let up = false; server.stdout.on('data', (d) => { if (d.toString().includes('games server on')) up = true; });
    for (let i = 0; i < 40 && !up; i++) await new Promise((r) => setTimeout(r, 100));
    try {
      const room = 'set-online-' + Math.random().toString(36).slice(2, 6);
      const url = `http://127.0.0.1:${port}/games.html?server=ws%3A%2F%2F127.0.0.1%3A${port}%2F&room=${room}&game=gomoku&seats=2&session=o1`;
      const p = await browser.newPage({ viewport: { width: 1280, height: 860 } });
      const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
      await p.goto(url, { waitUntil: 'networkidle' });
      await p.waitForFunction(() => window.__game && window.__game.view && window.__game.view.seats, null, { timeout: 8000 });
      await p.locator('.unit.cell[data-uid="113"]').click({ timeout: 4000 });
      await p.waitForFunction(() => window.__game.view.table.length === 1, null, { timeout: 4000 });
      await p.locator('#settingsBtn').click();
      await p.waitForSelector('#settingsModal', { timeout: 4000 });
      const ob = await p.locator('#settingsModal .settings-actions button').allTextContents();
      ok(ob.some((t) => /重连/.test(t)) && ob.some((t) => /保存录像/.test(t)) && ob.some((t) => /离开/.test(t)), `online settings menu has reconnect/save/leave (${ob.join(', ')})`);
      const [dl2] = await Promise.all([p.waitForEvent('download', { timeout: 6000 }), p.locator('#setSaveReplay').click()]);
      const data2 = JSON.parse(fs.readFileSync(await dl2.path(), 'utf8'));
      ok(data2.kind === 'easy-engine-replay' && data2.game === 'gomoku' && data2.log.length === 1, `server returns the replay record (${data2.log.length} intent, game ${data2.game})`);
      // reconnect button reconnects and keeps the view
      await p.locator('#setReconnect').click();
      await p.waitForTimeout(800);
      const v = await p.evaluate(() => window.__game.view);
      ok(v && v.table.length === 1, 'reconnect keeps the room state (stone still on the board)');
      ok(errs.length === 0, `online settings: no page errors (${errs.length})`);
      await p.close();
    } finally { server.kill(); }
  }
} finally { await browser.close(); srv.close(); }
console.log(failures === 0 ? '\nPASS: 0 failure(s)' : `\nFAIL: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
