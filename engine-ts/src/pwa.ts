// PWA support: register the service worker (offline shell + asset cache), wire the beforeinstallprompt
// install button (shell page), listen for updates, and expose a small install state for the UI.
// The manifest (manifest.webmanifest) + icons make the app installable on desktop (Chrome/Edge) and
// mobile (Android Chrome, iOS Safari via apple-touch-icon / apple-mobile-web-app-capable).
let deferredPrompt: { prompt: () => Promise<void>; userChoice?: Promise<{ outcome: string }> } | null = null;
let swReady = false;

export function registerPWA(): void {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    void navigator.serviceWorker.register('./sw.js', { scope: './' }).then((reg) => {
      swReady = true;
      // update check when the page becomes visible again
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void reg.update().catch(() => {}); });
      reg.addEventListener?.('updatefound', () => {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', () => { if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdateToast(); });
      });
    }).catch(() => {});
  } catch { /* */ }
}

function showUpdateToast(): void {
  if (document.getElementById('pwa-update')) return;
  const bar = document.createElement('div');
  bar.id = 'pwa-update';
  bar.style.cssText = 'position:fixed;left:50%;bottom:calc(16px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:200000;display:flex;gap:10px;align-items:center;background:var(--c-surface);border:1px solid var(--c-line);border-radius:999px;padding:8px 10px 8px 18px;box-shadow:var(--sh-3);font-size:13px;font-weight:700;color:var(--c-text)';
  bar.innerHTML = '<span>有新版本可用</span><button class="btn btn--primary btn--sm">更新</button>';
  bar.querySelector('button')!.onclick = () => { navigator.serviceWorker.getRegistration().then((r) => r?.waiting?.postMessage({ type: 'SKIP_WAITING' })); location.reload(); };
  document.body.appendChild(bar);
}

/** Initialise PWA behaviour for a page. `installBarId` is an optional element to show before install. */
export function initPWA(installBar?: HTMLElement | null): void {
  registerPWA();
  const standalone = (() => { try { return window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true; } catch { return false; } })();
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e as unknown as typeof deferredPrompt;
    if (installBar && !standalone) installBar.classList.add('show');
  });
  window.addEventListener('appinstalled', () => { deferredPrompt = null; installBar?.classList.remove('show'); });
  if (installBar) {
    const btn = installBar.querySelector('#installBtn') as HTMLButtonElement | null;
    const x = installBar.querySelector('#installX') as HTMLButtonElement | null;
    if (btn) btn.onclick = async () => {
      if (!deferredPrompt) return;
      try { void deferredPrompt.prompt(); const r = await deferredPrompt.userChoice; if (r?.outcome === 'accepted') deferredPrompt = null; } catch { /* */ }
      installBar.classList.remove('show');
    };
    if (x) x.onclick = () => { installBar.classList.remove('show'); try { sessionStorage.setItem('easy-engine:install-dismissed', '1'); } catch { /* */ } };
    try { if (sessionStorage.getItem('easy-engine:install-dismissed')) installBar.classList.remove('show'); } catch { /* */ }
  }
}

export function pwaState(): { sw: boolean; prompt: boolean; standalone: boolean } {
  let standalone = false;
  try { standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true; } catch { /* */ }
  return { sw: swReady, prompt: !!deferredPrompt, standalone };
}
