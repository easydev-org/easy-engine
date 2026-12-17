// E2E: sequential multi-step choice (chain) — the game issues one prompt per step; the client auto-enters
// target mode for each step, fires {type:'pick', target}, and a step can be retracted with {type:'undo'}.
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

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
let failures = 0; const ok = (c, m) => { if (c) console.log('  ok  ', m); else { console.error('  FAIL', m); failures++; } };

const { port, server } = await serve(ROOT);
const browser = await chromium.launch();
try {
  const base = `http://127.0.0.1:${port}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/ts-games/games.html?pack=./packs/gofish.wasm&seat=0&seats=2`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__game && window.__game.view && window.__game.local === true, null, { timeout: 8000 });

  // a synthetic 2-step chain view (step1: legal target seat 1; step2: legal target seat 1 too)
  await page.evaluate(() => {
    window.__sends = [];
    const mk = (step) => ({
      game: 'gofish', title: 'chain-test', you: 0,
      seats: [
        { seat: 0, name: 'P1', alive: true, status: [], handCount: 2, hand: [{ uid: 1, name: 'A', suit: 'spades', rank: 'A' }, { uid: 2, name: 'K', suit: 'hearts', rank: 'K' }], zones: {} },
        { seat: 1, name: 'P2', alive: true, status: [], handCount: 0, hand: [], zones: {} },
      ],
      table: [], chips: ['step ' + step], turn: { actor: 0, step: 'chain', round: 1 },
      prompt: { yours: true, text: '第 ' + step + ' 步', chain: { step, total: 2 },
        actions: [{ type: 'pick', label: '选择目标', target: { kind: 'player', targets: [1] } }] },
      over: null,
    });
    window.__mk = mk;
    const stage = document.getElementById('board');
    const send = (m) => window.__sends.push(m);
    window.__game.draw(stage, mk(1), send);
  });
  await page.waitForTimeout(120);

  // step 1 auto-entered target mode: legal seat 1 is highlighted, seat 0 is not (auto-enter happens via re-render)
  await page.evaluate(() => { const st = document.getElementById('board'); window.__game.draw(st, window.__mk(1), (m) => window.__sends.push(m)); });
  await page.waitForTimeout(80);
  const tgt = await page.evaluate(() => [...document.querySelectorAll('.unit.plate.targetable')].map((e) => Number(e.dataset.seat)));
  ok(tgt.length === 1 && tgt[0] === 1, `step 1 auto-enters target mode and highlights only legal target (${JSON.stringify(tgt)})`);

  // clicking the target fires a pick intent
  await page.evaluate(() => document.querySelector('.unit.plate.targetable').click());
  await page.waitForTimeout(80);
  const sent = await page.evaluate(() => window.__sends);
  ok(sent.length === 1 && sent[0].type === 'pick' && sent[0].target === 1, `clicking the legal target sent the pick intent (${JSON.stringify(sent[0])})`);

  // advance to step 2: the chain prompt shows step 2/2 and an undo button that sends {type:'undo'}
  await page.evaluate(() => { window.__sends = []; const st = document.getElementById('board'); window.__game.draw(st, window.__mk(2), (m) => window.__sends.push(m)); });
  await page.waitForTimeout(120);
  const btns = await page.evaluate(() => [...document.querySelectorAll('.hover-menu button')].map((b) => b.textContent));
  ok(btns.includes('撤回上一步'), `chain step 2 shows an undo control (${JSON.stringify(btns)})`);
  await page.evaluate(() => [...document.querySelectorAll('.hover-menu button')].find((b) => b.textContent === '撤回上一步').click());
  await page.waitForTimeout(80);
  const sent2 = await page.evaluate(() => window.__sends);
  ok(sent2.some((m) => m.type === 'undo'), `clicking undo sent {type:'undo'} (${JSON.stringify(sent2)})`);
  // step 2 also auto-entered target mode with its (new) legal target highlighted
  const tgt2 = await page.evaluate(() => [...document.querySelectorAll('.unit.plate.targetable')].map((e) => Number(e.dataset.seat)));
  ok(tgt2.length === 1 && tgt2[0] === 1, `step 2 auto-entered target mode (${JSON.stringify(tgt2)})`);
  ok(errors.length === 0, `no page errors (${errors.length})`);
  await page.close();
} finally {
  await browser.close();
  server.close();
}
console.log(failures === 0 ? '\nPASS: 0 failure(s)' : `\nFAIL: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
