// Service Worker — makes the game library + installed packs work offline.
//  · shell assets (html/js/json/theme) : network-first, fallback to the shell cache
//  · game assets (packs/*.wasm, cards/*.png, themes/*) : cache-first from the asset Cache Storage that
//    assets.ts fills (same cache name), so an installed game runs with no network at all; otherwise proxy
//    to network and let the page cache it on install.
const SHELL = 'easy-engine-shell-v4';
const ASSETS = 'easy-engine-assets-v1';
const SHELL_FILES = ['./shell.html', './games.html', './room.html', './room.js', './index.html', './games-ui.js', './app-shell.js', './theme.js', './games.json', './manifest.json', './manifest.webmanifest?v=2', './icon.svg?v=2', './icons/icon-192.png?v=2', './icons/icon-512.png?v=2', './icons/icon-180.png?v=2', './icons/icon-maskable-512.png?v=2'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(SHELL);
    for (const f of SHELL_FILES) { try { const r = await fetch(f); if (r.ok) await c.put(f, r); } catch { /* */ } }
    self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => { e.waitUntil((async () => { await self.clients.claim(); try { const keys = await caches.keys(); await Promise.all(keys.filter((k) => k !== SHELL && k !== ASSETS).map((k) => caches.delete(k))); } catch { /* */ } })()); });
self.addEventListener('message', (e) => { if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting(); });

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  const p = url.pathname;
  const isAsset = /\/(packs|cards|themes)\//.test(p);
  if (isAsset) {
    // cache-first: installed assets are content-addressed in the manifest, so a cached copy is valid
    e.respondWith((async () => {
      const c = await caches.open(ASSETS);
      const hit = await c.match(req);
      if (hit) return hit;
      const net = await fetch(req);
      if (net.ok) { try { await c.put(req, net.clone()); } catch { /* */ } }
      return net;
    })());
    return;
  }
  // shell: network-first with cache fallback (works offline once visited); navigations fall back to shell.html
  e.respondWith((async () => {
    const c = await caches.open(SHELL);
    try {
      const net = await fetch(req);
      if (net.ok) { try { await c.put(req, net.clone()); } catch { /* */ } return net; }
      const hit = await c.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') { const home = await c.match('./shell.html'); if (home) return home; }
      return net;
    } catch {
      const hit = await c.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') { const home = await c.match('./shell.html'); if (home) return home; }
      return new Response('offline', { status: 503 });
    }
  })());
});
