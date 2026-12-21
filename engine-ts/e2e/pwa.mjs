// E2E: PWA installability + mobile adaptation + fullscreen.
//  · manifest.webmanifest (standalone, 3 icons) + icons are served; service worker registers & controls
//  · shell shows the install bar when beforeinstallprompt fires (simulated)
//  · game page fullscreen button enters pseudo-fullscreen (body.fs), hides the bar, shows an exit button
//  · landscape phone: board fills height; portrait phone: page is forced to landscape (no rotate hint)
import http from 'node:http'; import path from 'node:path'; import fs from 'node:fs'; import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', 'examples');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const srv = http.createServer((req, res) => { const url = decodeURIComponent((req.url || '/').split('?')[0]); const f = path.join(ROOT, url); fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(d); }); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
let failures = 0; const ok = (c, m) => { if (c) console.log('  ok  ', m); else { console.error('  FAIL', m); failures++; } };
try {
  // ---- manifest + icons + service worker ----
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/ts-games/shell.html`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelectorAll('.game').length >= 15, null, { timeout: 8000 });
  const man = await page.evaluate(async () => { const r = await fetch('./manifest.webmanifest'); return { ok: r.ok, j: await r.json() }; });
  ok(man.ok && man.j.display === 'standalone' && man.j.start_url === './shell.html' && man.j.orientation === 'landscape-primary', `web app manifest: standalone, landscape-primary, start_url shell.html`);
  ok(man.j.icons.length === 3 && man.j.icons.some((i) => i.purpose === 'maskable') && man.j.icons.some((i) => i.sizes === '192x192') && man.j.icons.some((i) => i.sizes === '512x512'), `manifest icons: 192, 512 + maskable 512`);
  const iconsOk = await page.evaluate(async (icons) => { const out = []; for (const i of icons) { const r = await fetch(i.src); const b = await r.blob(); out.push(r.ok && b.size > 500); } return out; }, man.j.icons);
  ok(iconsOk.every(Boolean), `all manifest icons are served (${iconsOk.join(',')})`);
  ok(await page.locator('link[rel="manifest"]').count() === 1 && await page.locator('link[rel="apple-touch-icon"]').count() === 1 && await page.locator('meta[name="apple-mobile-web-app-capable"]').count() === 1, 'PWA meta tags present (manifest, apple-touch-icon, apple-mobile-web-app-capable)');
  // service worker (needs a secure context; 127.0.0.1 counts as secure)
  await page.waitForTimeout(800);
  const sw = await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); return { registered: !!reg, active: !!(reg && (reg.active || reg.waiting || reg.installing)) }; });
  ok(sw.registered && sw.active, 'service worker registered and active (offline shell cache)');
  // install bar hidden before prompt, shown when beforeinstallprompt fires
  ok(!(await page.locator('#installbar').evaluate((e) => e.classList.contains('show'))), 'install bar hidden before the browser offers install');
  await page.evaluate(() => {
    const ev = new Event('beforeinstallprompt'); ev.prompt = () => {}; ev.userChoice = Promise.resolve({ outcome: 'accepted' });
    window.dispatchEvent(ev);
  });
  await page.waitForTimeout(100);
  ok(await page.locator('#installbar').evaluate((e) => e.classList.contains('show')), 'install bar appears when beforeinstallprompt fires');
  await page.click('#installBtn').catch(() => {});
  await page.waitForTimeout(100);
  ok(!(await page.locator('#installbar').evaluate((e) => e.classList.contains('show'))), 'clicking install dismisses the bar');
  ok(errors.length === 0, `shell: no page errors (${errors.length})`);
  await page.close();

  // ---- portrait phone: rotate hint + fullscreen button ----
  {
    const ctx = await browser.newContext({ ...devices['iPhone 13'] });
    const p = await ctx.newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto(`${base}/ts-games/games.html?pack=./packs/chess.wasm&seat=0&seats=2&localroom=1&room=pwa-1`, { waitUntil: 'networkidle' });
    await p.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
    await p.waitForTimeout(700);
    ok(await p.locator('#rotateHint').count() === 0, 'no rotate hint — every game is forced landscape instead');
    const stage = await p.evaluate(() => { const r = document.querySelector('.table-stage').getBoundingClientRect(); const b = document.body.getBoundingClientRect(); const cs = getComputedStyle(document.body); return { w: Math.round(r.width), h: Math.round(r.height), bw: Math.round(b.width), bh: Math.round(b.height), tf: cs.transform }; });
    ok(stage.tf !== 'none' && stage.bw > stage.bh, `portrait phone rotates the page to forced landscape (body ${stage.bw}×${stage.bh}, ${stage.tf})`);
    ok(stage.w > stage.h, `game stage is landscape inside the rotated page (${stage.w}×${stage.h})`);
    await p.click('#fsBtn');
    await p.waitForTimeout(300);
    ok(await p.evaluate(() => document.body.classList.contains('fs')), 'fullscreen button enters fullscreen (body.fs)');
    ok(await p.locator('#fsExit').isVisible(), 'a floating exit-fullscreen button appears in fullscreen');
    await p.click('#fsExit');
    await p.waitForTimeout(200);
    ok(!(await p.evaluate(() => document.body.classList.contains('fs'))), 'exit button leaves fullscreen');
    ok(errs.length === 0, `portrait phone: no page errors (${errs.length})`);
    await p.close(); await ctx.close();
  }
  // ---- landscape phone: no rotate hint, stage fills height, fullscreen hides the bar ----
  {
    const ctx = await browser.newContext({ ...devices['iPhone 13 landscape'] });
    const p = await ctx.newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto(`${base}/ts-games/games.html?pack=./packs/gomoku.wasm&seat=0&seats=2&localroom=1&room=pwa-2`, { waitUntil: 'networkidle' });
    await p.waitForFunction(() => window.__game && window.__game.view, null, { timeout: 8000 });
    await p.waitForTimeout(700);
    ok(await p.locator('#rotateHint').count() === 0, 'landscape phone has no rotate hint');
    const st = await p.evaluate(() => { const r = document.querySelector('.table-stage').getBoundingClientRect(); const bar = document.querySelector('.gbar').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), vh: innerHeight, barH: Math.round(bar.height) }; });
    ok(st.h > st.vh - 120, `landscape: board stage fills the viewport height below the slim bar (${st.h} of ${st.vh}, bar ${st.barH})`);
    await p.click('#fsBtn');
    await p.waitForTimeout(300);
    const fs = await p.evaluate(() => ({ fs: document.body.classList.contains('fs'), barHidden: getComputedStyle(document.querySelector('.gbar')).display === 'none', stageW: Math.round(document.querySelector('.table-stage').getBoundingClientRect().width), stageH: Math.round(document.querySelector('.table-stage').getBoundingClientRect().height), vw: innerWidth, vh: innerHeight }));
    ok(fs.fs && fs.barHidden, 'fullscreen hides the top bar and side panel');
    ok(fs.stageH >= fs.vh * 0.95, `fullscreen stage fills the screen height (${fs.stageW}×${fs.stageH} of ${fs.vw}×${fs.vh})`);
    // click still works in fullscreen: place a stone
    await p.locator('.unit.cell[data-uid="113"]').click({ timeout: 4000 });
    await p.waitForFunction(() => window.__game.view.table.length === 1, null, { timeout: 4000 });
    ok(true, 'board interaction still works in fullscreen (placed a stone)');
    ok(errs.length === 0, `landscape phone: no page errors (${errs.length})`);
    await p.close(); await ctx.close();
  }
} finally { await browser.close(); srv.close(); }
console.log(failures === 0 ? '\nPASS: 0 failure(s)' : `\nFAIL: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
