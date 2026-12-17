// E2E: Hearthstone-style target picking — select a card, click the "select+target" action, a red dashed
// arrow follows the pointer, clicking a seat target fires the intent. Also checks card aspect ratio.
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
  // ---- gofish: select a card -> click 问牌 -> red dashed arrow -> click a seat target -> intent fires ----
  {
    console.log('\n[targeting: hover/arrow]');
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${base}/ts-games/games.html?pack=./packs/gofish.wasm&seat=0&seats=2`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__game && window.__game.view && window.__game.local === true, null, { timeout: 8000 });

    // card aspect ratio is not distorted: measure a card face bounding box
    // (screenshot geometry; card should be taller than wide, near 0.70 ratio)
    const ratio = await page.evaluate(() => {
      const el = document.querySelector('.unit.card.face[data-zone="hand"]');
      return el.offsetWidth / el.offsetHeight; // unrotated layout size (getBoundingClientRect includes rotation)
    });
    ok(ratio > 0.6 && ratio < 0.8, `card aspect ratio is near 0.70 (${ratio.toFixed(2)}) — no distortion`);

    // select a hand card, then click the 问牌 button -> enters target-picking mode
    await page.evaluate(() => document.querySelector('.unit.card.face[data-zone="hand"]').click());
    await page.evaluate(() => [...document.querySelectorAll('.prompt button')].find((b) => b.textContent === '问牌').click());
    await page.waitForTimeout(120);
    const active = await page.evaluate(() => !!document.querySelector('.prompt button.active'));
    ok(active, 'select+target action enters target-picking mode (button marked active)');

    // move the pointer over the stage -> the red dashed arrow becomes visible
    const stage = await page.$('.table-stage');
    const box = await stage.boundingBox();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.4);
    await page.waitForTimeout(80);
    const arrow = await page.evaluate(() => {
      const svg = document.querySelector('.target-arrow');
      if (!svg || svg.classList.contains('hidden')) return null;
      const line = svg.querySelector('line');
      return { stroke: line.getAttribute('stroke'), dash: line.getAttribute('stroke-dasharray'), x1: line.getAttribute('x1'), x2: line.getAttribute('x2') };
    });
    ok(arrow && /^#e5|red/i.test(arrow.stroke || '') && /3 2|,/.test(arrow.dash || ''), `red dashed arrow is shown following the pointer (${JSON.stringify(arrow)})`);

    // click the other seat: fires the intent; hand shrinks or turn changes
    const before = await page.evaluate(() => ({ actor: window.__game.view.turn.actor, hand: window.__game.view.seats[0].handCount }));
    await page.evaluate(() => { const pl = document.querySelectorAll('.unit.plate'); pl[pl.length - 1].click(); });
    await page.waitForTimeout(350);
    const after = await page.evaluate(() => ({ actor: window.__game.view.turn.actor, hand: window.__game.view.seats[0].handCount }));
    ok(after.hand !== before.hand || after.actor !== before.actor, `clicking the seat target fired the intent (hand ${before.hand}->${after.hand}, actor ${before.actor}->${after.actor})`);
    const arrowGone = await page.evaluate(() => document.querySelector('.target-arrow')?.classList.contains('hidden') ?? true);
    ok(arrowGone, 'arrow hides after the action fires');
    ok(errors.length === 0, `no page errors (${errors.length})`);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failures === 0 ? '\nPASS: 0 failure(s)' : `\nFAIL: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
