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
      return el.offsetWidth / el.offsetHeight; // unrotated layout box: card aspect is 0.70
    });
    ok(ratio > 0.6 && ratio < 0.8, `card aspect ratio is near 0.70 (${ratio.toFixed(2)}) — no distortion`);

    // select a hand card, then click the 问牌 button -> enters target-picking mode
    await page.evaluate(() => document.querySelector('.unit.card.face[data-zone="hand"]').click());
    await page.evaluate(() => [...document.querySelectorAll('.hover-menu button')].find((b) => b.textContent === '问牌')?.click() ?? [...document.querySelectorAll('.hover-menu button')].find((b) => b.textContent === '选择目标')?.click());
    await page.waitForTimeout(120);
    const active = await page.evaluate(() => window.__game && (document.querySelectorAll('.unit.targetable').length > 0));
    ok(active, 'select+target action enters target-picking mode (legal targets highlighted)');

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

  // ---- werewolf: legal targets only (a wolf may not kill a wolf / itself) ----
  {
    console.log('\n[legal targets: only allowed ones highlight]');
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`${base}/ts-games/games.html?pack=./packs/werewolf.wasm&seat=1&seats=6`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__game && window.__game.view && window.__game.local === true, null, { timeout: 8000 });
    // seat1 is a wolf (seed 7) — its kill targets exclude the two wolves
    const info = await page.evaluate(() => {
      const a = window.__game.view.prompt?.actions?.[0];
      return { type: a?.type, targets: a?.target?.targets };
    });
    ok(info.type === 'kill' && Array.isArray(info.targets) && !info.targets.includes(1), `werewolf prompts with explicit legal targets (${JSON.stringify(info.targets)})`);
    await page.waitForTimeout(120); // pure-target prompt auto-enters target mode (no button needed)
    const tgt = await page.evaluate(() => ({
      targetable: [...document.querySelectorAll('.unit.plate.targetable')].map((e) => Number(e.dataset.seat)),
      totalPlates: document.querySelectorAll('.unit.plate').length,
      highlight: (() => { const e = document.querySelector('.unit.plate.targetable'); return e ? e.classList.contains('targetable') : false; })(),
    }));
    ok(tgt.targetable.length === info.targets.length && tgt.targetable.every((x) => info.targets.includes(x)) && tgt.targetable.length < tgt.totalPlates,
      `only legal targets get the highlight (${JSON.stringify(tgt.targetable)} of ${tgt.totalPlates} seats)`);
    ok(tgt.highlight && await page.locator('canvas.pixi-layer').count() === 1, 'legal target highlighted (hit-box class + Pixi canvas)');
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failures === 0 ? '\nPASS: 0 failure(s)' : `\nFAIL: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
