// THE APP SHELL / GAME LIBRARY — the home screen, styled after Chogan: warm pastel paper, a search field,
// category chips, and square icon tiles with per-game accent colours. Clicking a tile opens a room lobby
// (create/join online, local with the logic pack, or spectate).
//
// Asset rules:
//   · the tile's main button downloads only the shared CLIENT ART (cards/themes), then opens the lobby.
//   · the LOGIC PACK (.wasm) is a SEPARATE per-game download (local/offline play, replays, local server).
// Sessions: a top-bar switcher lets one browser hold several identities with their own seat tokens.
import { BUILTIN_THEMES, applyTheme, parseTheme, type Theme } from './theme.js';
import { joinQRSvg, guestPageUrl, parseManualEntry, lanAddresses } from './lan-discovery.js';
import { fetchManifest, statusFor, installArt, installLogic, uninstallLogic, uninstallArt, loadState, type AssetManifest } from './assets.js';
import type { GameManifest } from './assets.js';
import { loadSessions, createSession, renameSession, selectSession, deleteSession, activeSession } from './session.js';
import { GAME_META, metaFor, iconSvg, CATEGORY_LABEL, type GameCategory, type GameMeta } from './game-meta.js';

const $ = (id: string) => document.getElementById(id)!;
const fmtBytes = (n: number) => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(2) + ' MB';

const themes: Theme[] = [...BUILTIN_THEMES];
let theme: Theme = themes[0]!;
let manifest: AssetManifest | undefined;
let pendingGame: GameMeta | undefined;
let activeCat: GameCategory | 'all' = 'all';
let query = '';

function initThemes() {
  const sel = $('theme') as HTMLSelectElement;
  sel.innerHTML = '';
  for (const t of themes) { const o = document.createElement('option'); o.value = t.id; o.textContent = t.title; sel.appendChild(o); }
  sel.onchange = () => { theme = themes.find((t) => t.id === sel.value) ?? themes[0]!; applyTheme(theme); try { localStorage.setItem('easy-engine:theme', theme.id); } catch { /* */ } };
  try { const saved = localStorage.getItem('easy-engine:theme'); if (saved) { const t = themes.find((x) => x.id === saved); if (t) { theme = t; sel.value = t.id; } } } catch { /* */ }
  applyTheme(theme);
  const dark = $('themeDark') as HTMLButtonElement;
  const cur = () => { try { return localStorage.getItem('easy-engine:dark'); } catch { return null; } };
  if (cur() === '1') document.documentElement.setAttribute('data-theme', 'dark');
  if (cur() === '0') document.documentElement.setAttribute('data-theme', 'light');
  dark.onclick = () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark' || (cur() === null && matchMedia('(prefers-color-scheme: dark)').matches);
    const next = isDark ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('easy-engine:dark', next === 'dark' ? '1' : '0'); } catch { /* */ }
  };
}

function params() { return new URLSearchParams(location.search); }
function defaultServer(): string { return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/`; }
function serverUrl(): string { return ($('server') as HTMLInputElement).value.trim(); }
function httpBase(): string {
  const s = serverUrl();
  if (s) return s.replace(/^ws(s?):\/\//i, 'http$1://').replace(/\/?$/, '/');
  return `${location.protocol}//${location.host}/`;
}

async function refreshRooms() {
  const box = $('rooms'); const info = $('roomsInfo');
  info.textContent = '加载中…'; box.innerHTML = '';
  try {
    const res = await fetch(httpBase() + 'rooms');
    if (!res.ok) { info.textContent = '服务器没有 /rooms 接口（静态托管时正常）'; return; }
    const list = await res.json() as { name: string; game: string; title: string; seats: number; players: { seat: number; name: string; online: boolean }[]; full: boolean }[];
    info.textContent = list.length ? `${list.length} 个房间` : '还没有房间（点一个游戏开始即可创建）';
    for (const r of list) {
      const el = document.createElement('div'); el.className = 'room';
      const mem = r.players.map((p) => `<span class="${p.online ? 'on' : 'off'}">${p.seat + 1}. ${p.name}${p.online ? '' : '(离线)'}</span>`).join('') || '<span class="off">空</span>';
      el.innerHTML = `<span class="rt">${r.name}</span><span class="rm">${r.title} · ${r.players.length}/${r.seats}</span><span class="mem">${mem}</span>`;
      const btn = document.createElement('button'); btn.className = 'btn btn--sm btn--primary'; btn.textContent = r.full ? '观战' : '加入';
      btn.onclick = () => joinRoom(r.name, r.game, r.seats, r.full);
      el.appendChild(btn);
      box.appendChild(el);
    }
  } catch (e) { info.textContent = '无法获取房间列表: ' + String(e); }
}

function joinRoom(room: string, game: string, seats: number, spectate: boolean) {
  const ses = activeSession();
  const server = serverUrl() || defaultServer();
  const u = new URL('./games.html', location.href);
  u.searchParams.set('server', server); u.searchParams.set('room', room); u.searchParams.set('game', game);
  u.searchParams.set('seats', String(seats)); u.searchParams.set('theme', theme.id); u.searchParams.set('session', ses.id);
  if (spectate) u.searchParams.set('spectate', '1');
  location.href = u.toString();
}

// ---------- sessions ----------
function renderSessions() {
  const st = loadSessions();
  const sel = $('session') as HTMLSelectElement;
  sel.innerHTML = '';
  for (const s of st.list) { const o = document.createElement('option'); o.value = s.id; o.textContent = s.name; sel.appendChild(o); }
  sel.value = st.active;
  sel.onchange = () => { selectSession(sel.value); renderSessions(); if (pendingGame) renderLobby(); };
  ($('sessionNew') as HTMLButtonElement).onclick = () => {
    const name = (prompt('新角色名字（例如 朋友1 / 玩家2）', `玩家${st.list.length + 1}`) || '').trim();
    if (!name) return;
    createSession(name);
    renderSessions();
  };
  ($('sessionRename') as HTMLButtonElement).onclick = () => {
    const a = activeSession(); const name = prompt('重命名角色', a.name); if (name) { renameSession(a.id, name.trim()); renderSessions(); }
  };
  ($('sessionDel') as HTMLButtonElement).onclick = () => {
    if (st.list.length <= 1) return;
    const a = activeSession(); if (confirm(`删除角色 ${a.name}？`)) { deleteSession(a.id); renderSessions(); }
  };
}

// ---------- game library ----------
function renderArtCard() {
  const st = loadState();
  $('artInstalled').textContent = st.artVersion ?? '未安装';
  $('artLatest').textContent = manifest?.art?.version ?? '-';
  $('artInfo').textContent = manifest?.art ? `${manifest.art.files.length} 个文件 · ${fmtBytes(manifest.art.files.reduce((a, f) => a + f.bytes, 0))}` : '';
  const btn = $('artUpdate') as HTMLButtonElement;
  const upToDate = !!manifest?.art && st.artVersion === manifest.art.version;
  btn.textContent = upToDate ? '已是最新' : (st.artVersion ? '增量更新客户端资源' : '下载客户端资源');
  btn.disabled = !manifest?.art || upToDate;
}

function renderCats() {
  const box = $('cats');
  box.innerHTML = '';
  for (const c of ['all', 'board', 'cards'] as const) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = CATEGORY_LABEL[c];
    b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(activeCat === c));
    b.onclick = () => { activeCat = c; renderCats(); renderGames(); };
    box.appendChild(b);
  }
}

function renderGames() {
  const wrap = $('games'); wrap.innerHTML = '';
  const statuses = manifest ? statusFor(manifest) : [];
  const games = (manifest?.games ?? GAME_META).map((g) => statuses.find((s) => s.game.id === g.id)?.game ?? ({ ...g, version: '', logic: { version: '', files: [] }, art: { version: '', files: [] } } as GameManifest));
  const q = query.trim().toLowerCase();
  let shown = 0;
  for (const g of games) {
    const m = metaFor(g.id, { title: g.title, minSeats: g.minSeats, maxSeats: g.maxSeats });
    if (activeCat !== 'all' && m.cat !== activeCat) continue;
    if (q && !(m.title + ' ' + m.en + ' ' + g.id + ' ' + m.blurb).toLowerCase().includes(q)) continue;
    shown++;
    const st = statuses.find((s) => s.game.id === g.id);
    const artOk = st?.artInstalled ?? false;
    const logicRec = st?.logic;
    const logicOk = !!logicRec && !st?.logicUpdate;
    const ready = artOk && logicOk;
    const badge = ready ? '<span class="badge ready">已下载</span>' : artOk ? '<span class="badge ready">可联机</span>' : '';
    const el = document.createElement('div'); el.className = 'game';
    el.style.setProperty('--game', m.color); el.style.setProperty('--game-soft', m.soft);
    el.innerHTML = `
      <button class="game__open" aria-label="${m.title}" style="all:unset;display:contents;cursor:pointer">
        <div class="game__icon">${badge}${iconSvg(m.icon)}</div>
      </button>
      <div class="game__name">${m.title}</div>
      <div class="game__sub">${m.en} · ${g.minSeats}–${g.maxSeats} 人 · ${fmtBytes(st?.logicBytes ?? 0)}</div>
      <div class="bar"><i class="pbar"></i></div>
      <div class="muted pmsg"></div>
      <div class="game__actions">
        <button class="btn btn--sm btn--primary play">${ready ? '开始游戏' : '下载并开始'}</button>
      </div>`;
    const pbar = el.querySelector('.pbar') as HTMLElement;
    const pmsg = el.querySelector('.pmsg') as HTMLElement;
    const playBtn = el.querySelector('button.play') as HTMLButtonElement;
    // ONE entry point: a game is its shared client art (downloaded once, incrementally) + its logic pack
    // (a tiny .wasm, ~10–36 KB). Clicking downloads whatever is missing/changed, then opens the lobby.
    const downloadAndOpen = async () => {
      if (!manifest || !st) return;
      playBtn.disabled = true;
      const artBytes = manifest.art ? manifest.art.files.reduce((a, f) => a + f.bytes, 0) : 0;
      const logicBytes = g.logic.files.reduce((a, f) => a + f.bytes, 0);
      const total = (artOk ? 0 : artBytes) + (logicOk ? 0 : logicBytes);
      let done = 0;
      try {
        if (!artOk && manifest.art) {
          const base = done;
          await installArt(manifest.art, (p) => {
            done = base + p.bytes;
            const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 100;
            pbar.style.width = pct + '%';
            pmsg.textContent = `下载中（资源 ${p.filesDone}/${p.filesTotal}）· ${pct}%`;
          });
        }
        if (!logicOk) {
          const base = done;
          await installLogic(g, (p) => {
            done = base + p.bytes;
            const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 100;
            pbar.style.width = pct + '%';
            pmsg.textContent = `下载中（逻辑包 ${p.filesDone}/${p.filesTotal}）· ${pct}%`;
          });
        }
        renderArtCard(); renderGames();
      } catch (e) { pmsg.textContent = '下载失败: ' + String(e); playBtn.disabled = false; return; }
      openLobby(m);
    };
    playBtn.onclick = () => void downloadAndOpen();
    (el.querySelector('.game__open') as HTMLElement).onclick = () => void downloadAndOpen();
    wrap.appendChild(el);
  }
  $('gamesInfo').textContent = q || activeCat !== 'all' ? `显示 ${shown} / ${games.length} 款` : `${games.length} 款游戏`;
  if (!shown) { const p = document.createElement('p'); p.className = 'empty'; p.textContent = '没有符合条件的游戏。'; p.style.gridColumn = '1/-1'; wrap.appendChild(p); }
}

// ---------- lobby modal ----------
function openLobby(g: GameMeta) {
  pendingGame = g;
  const panel = $('lobby') as HTMLElement;
  panel.classList.remove('hidden');
  (panel.querySelector('.modal') as HTMLElement).style.setProperty('--game', g.color);
  (panel.querySelector('.modal') as HTMLElement).style.setProperty('--game-soft', g.soft);
  $('lobbyIcon').innerHTML = iconSvg(g.icon);
  $('lobbyTitle').textContent = g.title;
  renderLobby();
}

function renderLobby() {
  if (!pendingGame) return;
  const g = pendingGame;
  const srv = serverUrl();
  const ses = activeSession();
  $('lobbyWho').textContent = `当前角色：${ses.name}`;
  const roomInp = $('lobbyRoom') as HTMLInputElement;
  if (!roomInp.value) roomInp.value = 'room-' + Math.random().toString(36).slice(2, 6);
  const seatSel = $('lobbySeats') as HTMLSelectElement;
  if (!seatSel.options.length || Number(seatSel.value) < g.minSeats || Number(seatSel.value) > g.maxSeats) {
    seatSel.innerHTML = '';
    for (let n = g.minSeats; n <= g.maxSeats; n++) { const o = document.createElement('option'); o.value = String(n); o.textContent = `${n} 人`; seatSel.appendChild(o); }
    seatSel.value = String(Math.min(g.maxSeats, Math.max(g.minSeats, 2)));
  }
  const seats = () => Number(seatSel.value) || g.maxSeats;
  ($('lobbyOnline') as HTMLButtonElement).onclick = () => {
    const room = roomInp.value.trim() || 'lobby';
    const server = srv || defaultServer();
    const u = new URL('./games.html', location.href);
    u.searchParams.set('server', server); u.searchParams.set('room', room); u.searchParams.set('game', g.id);
    u.searchParams.set('seats', String(seats())); u.searchParams.set('theme', theme.id);
    u.searchParams.set('session', ses.id);
    location.href = u.toString();
  };
  ($('lobbyLocal') as HTMLButtonElement).onclick = () => {
    const st = manifest ? statusFor(manifest).find((x) => x.game.id === g.id) : undefined;
    if (!st?.canPlayLocal) { $('lobbyMsg').textContent = '本地/单机需要该游戏的逻辑包 (.wasm) 已下载；点游戏图标会自动下载。'; return; }
    const room = roomInp.value.trim() || 'lobby';
    const u = new URL('./games.html', location.href);
    u.searchParams.set('pack', `./packs/${g.id}.wasm`); u.searchParams.set('seat', '0'); u.searchParams.set('seats', String(seats()));
    u.searchParams.set('theme', theme.id); u.searchParams.set('session', ses.id); u.searchParams.set('room', room);
    location.href = u.toString();
  };
  ($('lobbySpectate') as HTMLButtonElement).onclick = () => {
    const room = roomInp.value.trim() || 'lobby';
    const server = srv || defaultServer();
    const u = new URL('./games.html', location.href);
    u.searchParams.set('server', server); u.searchParams.set('room', room); u.searchParams.set('spectate', '1'); u.searchParams.set('theme', theme.id);
    location.href = u.toString();
  };
  ($('lobbyClose') as HTMLButtonElement).onclick = () => { pendingGame = undefined; $('lobby').classList.add('hidden'); };
  ($('lobby') as HTMLElement).onclick = (ev) => { if (ev.target === $('lobby')) { pendingGame = undefined; $('lobby').classList.add('hidden'); } };
}

async function initManifest() {
  try { manifest = await fetchManifest(); $('appver').textContent = 'v' + manifest.app.version; } catch { manifest = undefined; }
  renderGames(); renderArtCard();
}

function initButtons() {
  ($('artUpdate') as HTMLButtonElement).onclick = async () => {
    if (!manifest?.art) return;
    const btn = $('artUpdate') as HTMLButtonElement; btn.disabled = true; const bar = $('artBar');
    try {
      await installArt(manifest.art, (p) => { const pct = p.total ? Math.round((p.bytes / p.total) * 100) : 0; bar.style.width = pct + '%'; $('artInfo').textContent = `下载中 ${p.filesDone}/${p.filesTotal} · ${pct}%`; });
      $('artInfo').textContent = '客户端资源已更新'; renderArtCard(); renderGames();
    } catch (e) { $('artInfo').textContent = '失败: ' + String(e); btn.disabled = false; }
  };
  ($('artUninstall') as HTMLButtonElement).onclick = async () => { await uninstallArt(); renderArtCard(); renderGames(); };
  const roomsBtn = document.getElementById('roomsRefresh') as HTMLButtonElement | null;
  if (roomsBtn) roomsBtn.onclick = () => void refreshRooms();
  ($('updateAll') as HTMLButtonElement).onclick = async () => {
    if (!manifest) return;
    if (manifest.art) await installArt(manifest.art);
    for (const g of manifest.games) { try { await installLogic(g); } catch (e) { console.warn('update failed', g.id, e); } }
    renderGames(); renderArtCard();
  };
  const search = $('search') as HTMLInputElement;
  search.oninput = () => { query = search.value; renderGames(); };
}

async function initJoinHost() {
  ($('server') as HTMLInputElement).onchange = (ev) => { $('mode').textContent = (ev.target as HTMLInputElement).value.trim() ? '联机' : '本地'; if (pendingGame) renderLobby(); };
  ($('join') as HTMLButtonElement).onclick = () => {
    const server = serverUrl() || defaultServer();
    const room = ($('room') as HTMLInputElement).value || 'lobby';
    const ses = activeSession();
    const u = new URL('./games.html', location.href);
    u.searchParams.set('server', server); u.searchParams.set('room', room); u.searchParams.set('theme', theme.id); u.searchParams.set('session', ses.id);
    location.href = u.toString();
  };
  ($('host') as HTMLButtonElement).onclick = async () => {
    const addr = lanAddresses(); const hostIp = addr[0] || location.hostname; const port = 8096;
    $('lanrow').classList.remove('hidden'); $('lanaddr').textContent = `${hostIp}:${port}`;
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
  drop.onclick = () => file.click();
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer?.files?.[0]; if (f) loadPackFile(f); };
  file.onchange = () => { const f = file.files?.[0]; if (f) loadPackFile(f); };
}

async function loadPackFile(f: File) {
  const buf = await f.arrayBuffer(); const blob = new Blob([buf], { type: 'application/wasm' }); const url = URL.createObjectURL(blob);
  const u = new URL('./games.html', location.href);
  u.searchParams.set('pack', url); u.searchParams.set('seat', '0');
  u.searchParams.set('seats', String(Number(prompt('几人游戏？(seats)', '2') || '2'))); u.searchParams.set('theme', theme.id);
  location.href = u.toString();
}

async function loadExternalTheme(url: string) {
  try { const res = await fetch(url); const t = parseTheme(await res.text()); themes.push(t); initThemes(); const sel = $('theme') as HTMLSelectElement; sel.value = t.id; theme = t; applyTheme(t); }
  catch (e) { console.warn('theme pack load failed', e); }
}

function registerServiceWorker() {
  try { if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) void navigator.serviceWorker.register('./sw.js').catch(() => { /* */ }); } catch { /* */ }
}

function boot() {
  registerServiceWorker();
  initThemes();
  renderCats();
  renderSessions();
  void initManifest();
  initButtons();
  initJoinHost();
  initPackLoader();
  if (serverUrl() || (window as unknown as { __EASY_SERVER__?: number }).__EASY_SERVER__) void refreshRooms();
  const tp = params().get('theme-pack');
  if (tp) void loadExternalTheme(tp);
}
boot();
export { guestPageUrl, loadPackFile };
