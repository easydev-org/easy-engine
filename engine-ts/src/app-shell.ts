// THE APP SHELL / GAME LIBRARY — the home screen.
// Shows the open games with: installed version vs latest version (logic pack + client art separately),
// install / incremental-update / uninstall (assets.ts: content-addressed manifest + Cache Storage), play
// (local-first .wasm or remote server), LAN hosting with a QR fallback, a .wasm pack loader, and themes.
import { BUILTIN_THEMES, applyTheme, parseTheme, type Theme } from './theme.js';
import { joinQRSvg, guestPageUrl, parseManualEntry, lanAddresses } from './lan-discovery.js';
import { fetchManifest, statusFor, installGame, installArt, uninstallGame, loadState, type AssetManifest } from './assets.js';
import type { GameManifest } from './assets.js';

const $ = (id: string) => document.getElementById(id)!;
const fmtBytes = (n: number) => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(2) + ' MB';

const BUILTIN_GAMES = [
  { id: 'blackjack', title: 'Blackjack', minSeats: 1, maxSeats: 4 },
  { id: 'uno', title: 'UNO', minSeats: 2, maxSeats: 6 },
  { id: 'gofish', title: 'Go Fish 钓鱼', minSeats: 2, maxSeats: 4 },
  { id: 'loveletter', title: 'Love Letter 情书', minSeats: 2, maxSeats: 2 },
  { id: 'doudizhu', title: '斗地主', minSeats: 3, maxSeats: 3 },
  { id: 'holdem', title: "Texas Hold'em 德州", minSeats: 2, maxSeats: 6 },
  { id: 'werewolf', title: '狼人杀', minSeats: 6, maxSeats: 6 },
  { id: 'autochess', title: '自走棋', minSeats: 2, maxSeats: 4 },
  { id: 'hearthstone', title: '炉石传说', minSeats: 2, maxSeats: 2 },
  { id: 'sanguosha', title: '三国杀', minSeats: 4, maxSeats: 4 },
];

const themes: Theme[] = [...BUILTIN_THEMES];
let theme: Theme = themes[0]!;
let manifest: AssetManifest | undefined;
const cardEls = new Map<string, HTMLElement>();

function initThemes() {
  const sel = $('theme') as HTMLSelectElement;
  sel.innerHTML = '';
  for (const t of themes) { const o = document.createElement('option'); o.value = t.id; o.textContent = t.title; sel.appendChild(o); }
  sel.onchange = () => { theme = themes.find((t) => t.id === sel.value) ?? themes[0]!; applyTheme(theme); try { localStorage.setItem('easy-engine:theme', theme.id); } catch { /* */ } };
  try { const saved = localStorage.getItem('easy-engine:theme'); if (saved) { const t = themes.find((x) => x.id === saved); if (t) { theme = t; sel.value = t.id; } } } catch { /* */ }
  applyTheme(theme);
}

function params() { return new URLSearchParams(location.search); }

/** Navigate to the generic games page for a game (local-first .wasm pack, or a server). */
function playGame(g: { id: string; minSeats: number }) {
  const server = ($('server') as HTMLInputElement).value.trim();
  const room = ($('room') as HTMLInputElement).value || 'lobby';
  const u = new URL('./games.html', location.href);
  u.searchParams.set('pack', `./packs/${g.id}.wasm`);
  u.searchParams.set('seat', '0');
  u.searchParams.set('seats', String(g.minSeats));
  u.searchParams.set('theme', theme.id);
  if (server) { u.searchParams.delete('pack'); u.searchParams.set('game', g.id); u.searchParams.set('room', room); u.searchParams.set('server', server); }
  location.href = u.toString();
}

function renderArtCard() {
  const st = loadState();
  const installed = st.artVersion ? `${st.artVersion}` : '未安装';
  const latest = manifest?.art?.version ?? '-';
  $('artInstalled').textContent = installed;
  $('artLatest').textContent = latest;
  $('artInfo').textContent = manifest?.art ? `${manifest.art.files.length} 个文件 · ${fmtBytes(manifest.art.files.reduce((a, f) => a + f.bytes, 0))}` : '';
  const btn = $('artUpdate') as HTMLButtonElement;
  const upToDate = !!manifest?.art && st.artVersion === manifest.art.version;
  btn.textContent = upToDate ? '已是最新' : (st.artVersion ? '增量更新美术资源' : '下载美术资源');
  btn.disabled = !manifest?.art || upToDate;
}

function renderGames() {
  const wrap = $('games'); wrap.innerHTML = ''; cardEls.clear();
  const statuses = manifest ? statusFor(manifest) : [];
  const games = (manifest?.games ?? BUILTIN_GAMES).map((g) => statuses.find((s) => s.game.id === g.id)?.game ?? ({ ...g, version: '', logic: { version: '', files: [] }, art: { version: '', files: [] } } as GameManifest));
  for (const g of games) {
    const st = statuses.find((s) => s.game.id === g.id);
    const installed = st?.installed;
    const el = document.createElement('div');
    el.className = 'game';
    const logicInstalled = installed?.logicVersion ?? '未安装';
    const artInstalled = installed?.artVersion ?? '未安装';
    const anyUpdate = st?.anyUpdate ?? true;
    const ready = !!installed && !anyUpdate;
    const badge = ready ? '<span class="badge ready">已就绪</span>' : (installed ? '<span class="badge update">有更新</span>' : '<span class="badge">未安装</span>');
    el.innerHTML = `
      <div class="t"><span>${g.title}</span>${badge}</div>
      <div class="s">${g.minSeats}–${g.maxSeats} 人 · <code>${g.id}</code></div>
      <div class="vline"><span class="k">逻辑包 (wasm)</span><span class="ver">${installed ? logicInstalled.slice(0, 8) : '未安装'} → ${g.logic.version ? g.logic.version.slice(0, 8) : '-'}</span></div>
      <div class="vline"><span class="k">客户端美术</span><span class="ver">${installed ? artInstalled.slice(0, 8) : '未安装'} → ${g.art.version ? g.art.version.slice(0, 8) : '-'}</span></div>
      <div class="vline"><span class="k">大小</span><span class="ver">${fmtBytes(g.logic.files.reduce((a, f) => a + f.bytes, 0) + g.art.files.reduce((a, f) => a + f.bytes, 0))}</span></div>
      <div class="bar"><i class="pbar"></i></div>
      <div class="muted pmsg" style="min-height:16px"></div>
      <div class="row" style="margin:0">
        <button class="play small" ${!ready ? 'disabled' : ''}>${ready ? '开始游戏' : '需先安装/更新'}</button>
        <button class="upd small primary" ${!manifest || !anyUpdate ? 'disabled' : ''}>${installed ? (anyUpdate ? '增量更新' : '已是最新') : '下载安装'}</button>
        <button class="un small ghost" ${!installed ? 'disabled' : ''}>卸载</button>
      </div>`;
    cardEls.set(g.id, el);
    const pbar = el.querySelector('.pbar') as HTMLElement;
    const pmsg = el.querySelector('.pmsg') as HTMLElement;
    const playBtn = el.querySelector('button.play') as HTMLButtonElement;
    const updBtn = el.querySelector('button.upd') as HTMLButtonElement;
    const unBtn = el.querySelector('button.un') as HTMLButtonElement;
    playBtn.onclick = () => playGame(g);
    unBtn.onclick = async () => { await uninstallGame(g.id); renderGames(); renderArtCard(); };
    updBtn.onclick = async () => {
      if (!manifest) return;
      updBtn.disabled = true;
      try {
        await installGame(g, (p) => {
          const pct = p.total ? Math.round((p.bytes / p.total) * 100) : 0;
          pbar.style.width = pct + '%';
          pmsg.textContent = `下载中 ${p.filesDone}/${p.filesTotal} · ${pct}%`;
        });
        pmsg.textContent = '安装完成';
        renderGames(); renderArtCard();
      } catch (e) { pmsg.textContent = '失败: ' + String(e); updBtn.disabled = false; }
    };
    wrap.appendChild(el);
  }
}

async function initManifest() {
  try {
    manifest = await fetchManifest();
    $('appver').textContent = 'v' + manifest.app.version;
  } catch { manifest = undefined; }
  renderGames();
  renderArtCard();
}

async function initArtButton() {
  ($('artUpdate') as HTMLButtonElement).onclick = async () => {
    if (!manifest?.art) return;
    const btn = $('artUpdate') as HTMLButtonElement; btn.disabled = true;
    const bar = $('artBar');
    try {
      await installArt(manifest.art, (p) => { const pct = p.total ? Math.round((p.bytes / p.total) * 100) : 0; bar.style.width = pct + '%'; $('artInfo').textContent = `下载中 ${p.filesDone}/${p.filesTotal} · ${pct}%`; });
      $('artInfo').textContent = '美术资源已更新';
      renderArtCard(); renderGames();
    } catch (e) { $('artInfo').textContent = '失败: ' + String(e); btn.disabled = false; }
  };
  ($('updateAll') as HTMLButtonElement).onclick = async () => {
    if (!manifest) return;
    for (const g of manifest.games) { try { await installGame(g); } catch (e) { console.warn('update failed', g.id, e); } }
    renderGames(); renderArtCard();
  };
}

async function initJoinHost() {
  ($('server') as HTMLInputElement).onchange = (ev) => {
    const v = (ev.target as HTMLInputElement).value.trim();
    $('mode').textContent = v ? '联机' : '本地';
  };
  ($('join') as HTMLButtonElement).onclick = () => {
    const server = ($('server') as HTMLInputElement).value.trim() || `ws://${location.hostname}:8096/`;
    const room = ($('room') as HTMLInputElement).value || 'lobby';
    const u = new URL('./games.html', location.href);
    u.searchParams.set('server', server); u.searchParams.set('room', room); u.searchParams.set('theme', theme.id);
    location.href = u.toString();
  };
  ($('host') as HTMLButtonElement).onclick = async () => {
    const addr = lanAddresses();
    const hostIp = addr[0] || location.hostname;
    const port = 8096;
    $('lanrow').classList.remove('hidden');
    $('lanaddr').textContent = `${hostIp}:${port}`;
    $('qr').innerHTML = await joinQRSvg(hostIp, port, { room: ($('room') as HTMLInputElement).value || 'lobby' });
    $('hostinfo').textContent = `本机地址 ${hostIp}:${port} · 用 lan-host 启动服务器后，其他设备扫码即可加入`;
    ($('manualbtn') as HTMLButtonElement).onclick = () => {
      try { const ws = parseManualEntry(($('manual') as HTMLInputElement).value, port); ($('server') as HTMLInputElement).value = ws; ($('join') as HTMLButtonElement).click(); }
      catch (e) { $('hostinfo').textContent = '地址无效: ' + String(e); }
    };
  };
}

function initPackLoader() {
  const drop = $('drop'); const file = $('file') as HTMLInputElement;
  const pick = () => file.click();
  drop.onclick = pick;
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer?.files?.[0]; if (f) loadPackFile(f); };
  file.onchange = () => { const f = file.files?.[0]; if (f) loadPackFile(f); };
}

/** Load a dropped .wasm pack locally: open the generic games page in local-first mode (?pack=<blobURL>). */
async function loadPackFile(f: File) {
  const buf = await f.arrayBuffer();
  const blob = new Blob([buf], { type: 'application/wasm' });
  const url = URL.createObjectURL(blob);
  const u = new URL('./games.html', location.href);
  u.searchParams.set('pack', url);
  u.searchParams.set('seat', '0');
  const seats = Number((prompt('几人游戏？(seats)', '2') || '2'));
  u.searchParams.set('seats', String(seats));
  u.searchParams.set('theme', theme.id);
  location.href = u.toString();
}

/** Optionally load a theme pack from a URL (?theme-pack=<url> → ./themes/<id>.theme.json). */
async function loadExternalTheme(url: string) {
  try { const res = await fetch(url); const t = parseTheme(await res.text()); themes.push(t); initThemes(); const sel = $('theme') as HTMLSelectElement; sel.value = t.id; theme = t; applyTheme(t); }
  catch (e) { console.warn('theme pack load failed', e); }
}

function registerServiceWorker() {
  // offline support: cache shell + installed packs/cards (see sw.js). Best-effort; HTTPS/localhost only.
  try { if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) void navigator.serviceWorker.register('./sw.js').catch(() => { /* */ }); } catch { /* */ }
}

function boot() {
  registerServiceWorker();
  initThemes();
  void initManifest();
  void initArtButton();
  initJoinHost();
  initPackLoader();
  const tp = params().get('theme-pack');
  if (tp) void loadExternalTheme(tp);
}
boot();
export { playGame, loadPackFile, guestPageUrl };
