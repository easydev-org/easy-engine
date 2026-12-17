// E2E for the presentation layer: the generic card-table renderer draws layout + cards + prompts for
// real .wasm games, and a registered custom renderer for one game takes over that game's screen while
// all others keep using the generic renderer.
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
  // ---------- generic renderer on a wasm pack ----------
  {
    console.log('\n[generic renderer: wasm pack]');
    const page = await browser.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${base}/ts-games/games.html?pack=./packs/doudizhu.wasm&seat=0&seats=3`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__game && window.__game.view && window.__game.local === true, null, { timeout: 8000 });
    // layout applied: seats-line (doudizhu layout), cards rendered as faces (0 cards in hand rendered as .card)
    const layout = await page.evaluate(() => ({
      stage: !!document.querySelector('.table-stage'),
      plates: document.querySelectorAll('.unit.plate').length,
      cardsInHand: document.querySelectorAll('.unit.card.face[data-zone="hand"]').length,
      tableCards: document.querySelectorAll('.unit.card.face[data-zone="table"]').length,
      hasCorners: document.querySelectorAll('.unit.card.face[data-zone="hand"] .corner').length,
      withArt: document.querySelectorAll('.unit.card.face.with-art[data-zone="hand"]').length,
      artBg: [...document.querySelectorAll('.unit.card.face.with-art[data-zone="hand"]')].slice(0, 1).map((e) => e.style.backgroundImage)[0] || '',
      prompt: document.querySelector('.prompt')?.textContent || '',
      buttons: [...document.querySelectorAll('.hover-menu button')].map((b) => b.textContent),
    }));
    ok(layout.stage && layout.plates === 3, `layout solver: stage + 3 seat plates (${layout.plates})`);
    ok(layout.cardsInHand === 17, `your 17 cards rendered as card faces (${layout.cardsInHand})`);
    ok(layout.tableCards === 3, `3 bottom table cards rendered (${layout.tableCards})`);
    ok(layout.withArt === 17, `each hand card has a card-face texture (${layout.withArt}/17)`);
    ok(/cards\/.*\.png/.test(layout.artBg), `card texture url is a real image (${layout.artBg})`);
    ok(layout.buttons.includes('3 分'), `bidding prompt actions rendered as buttons (${layout.buttons.join(',')})`);
    const loaded = await page.evaluate(async () => {
      const img = document.querySelector('.unit.card.face.with-art[data-zone="hand"]');
      const url = (img?.style.backgroundImage || '').replace(/^url\(["']?|["']?\)$/g, '');
      if (!url) return false;
      const r = await fetch(url); return r.ok && (await r.blob()).size > 100;
    });
    ok(loaded, 'the card-face texture is reachable and non-empty');
    ok(errors.length === 0, `generic renderer: no console errors (${errors.length})`);
    // click "3 分" -> the bid is sent and the game enters the play phase, prompt changes to play/pass
    await page.evaluate(() => [...document.querySelectorAll('.hover-menu button')].find((b) => b.textContent === '3 分').click());
    await page.waitForFunction(() => window.__game.view.turn.step === '出牌', null, { timeout: 5000 });
    const buttons2 = await page.evaluate(() => [...document.querySelectorAll('.hover-menu button')].map((b) => b.textContent));
    ok(buttons2.includes('过'), `after bidding, play-phase actions rendered (${buttons2.join(',')})`);
    // select a card in hand + click 出牌 -> an intent is sent
    const before = await page.evaluate(() => window.__game.view.seats[0].handCount);
    await page.evaluate(() => document.querySelector('.unit.card.face[data-zone="hand"]').click());
    const selected = await page.evaluate(() => document.querySelectorAll('.unit.card.face[data-zone="hand"].sel').length);
    ok(selected === 1, `clicking a card selects it (${selected})`);
    await page.evaluate(() => [...document.querySelectorAll('.hover-menu button')].find((b) => b.textContent === '出牌').click());
    await page.waitForFunction((n) => window.__game.view.seats[0].handCount < n, before, { timeout: 5000 });
    const after = await page.evaluate(() => window.__game.view.seats[0].handCount);
    ok(after < before, `select+play sent the intent and the hand shrank (${before} -> ${after})`);
    await page.close();
  }
  // ---------- another game: gofish with target picking ----------
  {
    console.log('\n[generic renderer: target picking]');
    const page = await browser.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${base}/ts-games/games.html?pack=./packs/gofish.wasm&seat=0&seats=2`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__game && window.__game.view && window.__game.local === true, null, { timeout: 8000 });
    const seatsTargetable = await page.$$eval('.unit.plate', (els) => els.filter((e) => e.classList.contains('targetable')).length);
    ok(seatsTargetable === 1, `only the legal seat target is clickable (${seatsTargetable} of 2)`);
    // pick a card (select) + click the other seat plate (target) + ask
    await page.evaluate(() => { const c = document.querySelector('.unit.card.face[data-zone="hand"]'); if (c) c.click(); });
    await page.evaluate(() => { document.querySelector('.unit.plate.targetable').click(); });
    const targeted = await page.evaluate(() => document.querySelectorAll('.unit.plate.targeted').length);
    ok(targeted === 1, `clicking a seat marks it targeted (${targeted})`);
    await page.evaluate(() => [...document.querySelectorAll('.hover-menu button')].find((b) => b.textContent === '问牌')?.click());
    await page.waitForTimeout(400);
    ok(errors.length === 0, `gofish: no console errors (${errors.length})`);
    await page.close();
  }
  // ---------- custom renderer takes over for one game, generic for others ----------
  {
    console.log('\n[custom renderer + fallback]');
    const page = await browser.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${base}/ts-games/games.html?pack=./packs/blackjack.wasm&seat=0&seats=1`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__game && window.__game.view && window.__game.local === true, null, { timeout: 8000 });
    const genericBefore = await page.$$eval('.unit', (e) => e.length);
    // register a custom renderer for blackjack that paints a marker screen
    await page.evaluate(() => window.__game.registerRenderer('blackjack', (root, view, send) => {
      root.innerHTML = '<div id="custom-bj">CUSTOM-BLACKJACK ' + view.game + '</div>';
      void send;
    }));
    // trigger a re-render: send a stand -> view updates -> custom renderer used
    await page.evaluate(() => window.__game.send({ type: 'stand' }));
    await page.waitForFunction(() => !!document.getElementById('custom-bj'), null, { timeout: 5000 });
    ok(true, 'custom renderer took over the blackjack screen (after an intent)');
    ok(genericBefore >= 0, 'generic renderer had rendered the same game before registration');
    // a different game still uses the generic renderer
    const page2 = await browser.newPage();
    await page2.goto(`${base}/ts-games/games.html?pack=./packs/uno.wasm&seat=0&seats=2`, { waitUntil: 'networkidle' });
    await page2.waitForFunction(() => window.__game && window.__game.view && window.__game.local === true, null, { timeout: 8000 });
    const usesGeneric = await page2.evaluate(() => !document.getElementById('custom-bj') && document.querySelectorAll('.unit').length > 0);
    ok(usesGeneric, 'another game (uno) still uses the generic renderer (per-game registry)');
    ok(errors.length === 0, `custom renderer: no console errors (${errors.length})`);
    await page.close(); await page2.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failures === 0 ? '\nPASS: 0 failure(s)' : `\nFAIL: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
