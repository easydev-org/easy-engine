// Service Worker — makes the game library + installed packs work offline.
//  · shell assets (html/js/json/theme) : network-first, fallback to the shell cache
//  · game assets (packs/*.wasm, cards/*.png, themes/*) : cache-first from the asset Cache Storage that
//    assets.ts fills (same cache name), so an installed game runs with no network at all; otherwise proxy
//    to network and let the page cache it on install.
const SHELL = 'easy-engine-shell-v1';
const ASSETS = 'easy-engine-assets-v1';
const SHELL_FILES = ['./shell.html', './games.html', './index.html', './games-ui.js', './app-shell.js', './theme.js', './games.json', './manifest.json'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(SHELL);
    for (const f of SHELL_FILES) { try { const r = await fetch(f); if (r.ok) await c.put(f, r); } catch { /* */ } }
    self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });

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
  // shell: network-first with cache fallback (works offline once visited)
  e.respondWith((async () => {
    const c = await caches.open(SHELL);
    try {
      const net = await fetch(req);
      if (net.ok) { try { await c.put(req, net.clone()); } catch { /* */ } return net; }
      // non-OK (e.g. 503 offline / 502) -> fall back to the cached shell copy
      const hit = await c.match(req, { ignoreSearch: true });
      if (hit) return hit;
      return net;
    } catch {
      const hit = await c.match(req, { ignoreSearch: true });
      if (hit) return hit;
      return new Response('offline', { status: 503 });
    }
  })());
});
