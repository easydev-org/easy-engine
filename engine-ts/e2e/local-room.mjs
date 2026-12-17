// E2E: local room — create a local room, add players to seats, switch viewpoint only among joined seats,
// and alternate moves (seat 0 then seat 1) without getting stuck.
import http from 'node:http'; import path from 'node:path'; import fs from 'node:fs'; import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', 'examples');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const srv = http.createServer((req, res) => { const url = decodeURIComponent((req.url || '/').split('?')[0]); const f = path.join(ROOT, url); fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(d); }); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
let failures = 0; const ok = (c, m) => { if (c) console.log('  ok  ', m); else { console.error('  FAIL', m); failures++; } };
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/ts-games/games.html?pack=./packs/chess.wasm&seat=0&seats=2&localroom=1&room=local-e2e`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
  const init = await page.evaluate(() => ({ joined: window.__game.joined, active: window.__game.activeSeat, seat: window.__game.view.you }));
  ok(init.joined.filter(Boolean).length === 1 && init.joined[0] && init.joined[1] === null && init.active === 0, `local room starts with only the creator in seat 0 (empty seat 1 cannot be viewed yet)`);
  const chips0 = await page.locator('#roommembers .member').allTextContents();
  ok(/空位/.test(chips0[1]) && /当前视角/.test(chips0[0]), `room panel lists seats (${chips0.join(' | ')})`);
  // join seat 1: prompt gives a new local identity
  page.evaluate(() => { window.prompt = () => '朋友B'; });
  await page.locator('#roommembers .member.joinable').first().click();
  await page.waitForTimeout(200);
  const joined = await page.evaluate(() => window.__game.joined);
  ok(joined[1] === '朋友B', `clicking an empty seat joins a new local player (${JSON.stringify(joined)})`);
  // switching viewpoint to seat 1
  await page.locator('#roommembers .member.online:not(.active)').first().click();
  await page.waitForFunction(() => window.__game.view.you === 1, null, { timeout: 4000 });
  ok(true, 'clicking a joined player switches the viewpoint to their seat');
  // switch back to seat 0, move e2-e4
  await page.locator('#roommembers .member.online:not(.active)').first().click();
  await page.waitForFunction(() => window.__game.view.you === 0, null, { timeout: 4000 });
  await page.locator('.unit.shape-circle[data-uid="10052"]').click({ force: true });
  await page.waitForTimeout(200);
  await page.locator('.unit.cell[data-uid="37"]').click({ timeout: 4000 });
  await page.waitForFunction(() => window.__game.view.turn.actor === 1, null, { timeout: 4000 });
  // now seat 1's turn: switch to seat 1 and move e7-e5 -> NO STUCK
  await page.locator('#roommembers .member.online:not(.active)').first().click();
  await page.waitForFunction(() => window.__game.view.you === 1 && !!window.__game.view.prompt, null, { timeout: 4000 });
  ok(true, 'after seat 0 moves, switching to seat 1 gives them a live prompt (not stuck)');
  await page.locator('.unit.shape-circle[data-uid="10012"]').click({ force: true });
  await page.waitForTimeout(200);
  await page.locator('.unit.cell[data-uid="29"]').click({ timeout: 4000 });
  await page.waitForFunction(() => window.__game.view.turn.actor === 0, null, { timeout: 4000 });
  ok(true, 'seat 1 move accepted and turn passes back to seat 0');
  // empty seat cannot be viewed: 3-seat game, seat 2 not joined -> setActiveSeat(2) returns false
  const page3 = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  await page3.goto(`${base}/ts-games/games.html?pack=./packs/gomoku.wasm&seat=0&seats=2&localroom=1&room=local-e2e-2`, { waitUntil: 'networkidle' });
  await page3.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
  const refused = await page3.evaluate(() => window.__game.setActiveSeat(1));
  ok(refused === false && await page3.evaluate(() => window.__game.activeSeat) === 0, 'cannot switch the viewpoint to an unjoined seat');
  await page3.close();
  ok(errors.length === 0, `no page errors (${errors.length})`);
  await page.screenshot({ path: '/tmp/localroom-e2e.png' });
  await page.close();
} finally { await browser.close(); srv.close(); }
console.log(failures === 0 ? '\nPASS: 0 failure(s)' : `\nFAIL: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
