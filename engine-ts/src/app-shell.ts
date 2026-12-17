// THE APP SHELL / GAME LIBRARY — the home screen.
//
// Asset rules:
//   · clicking "下载" on a game installs only the shared CLIENT ART (+ the art bundle panel downloads art).
//   · the LOGIC PACK (.wasm) is a SEPARATE download, per game — needed only for local/offline play, replays,
//     or hosting a local authoritative server. Online play needs only the client art.
//   · each game card shows: art version (installed→latest) and logic version (已装→最新), size, progress.
//
// Play flow: click a game -> pick/create a ROOM -> join (online, via a server) or play locally (needs wasm).
// Sessions: a top-bar session switcher lets one browser hold several identities (each with its own seat
// tokens), so you can seat several players in the same room or in different rooms (friend battles / self-sim).
import { BUILTIN_THEMES, applyTheme, parseTheme, type Theme } from './theme.js';
import { joinQRSvg, guestPageUrl, parseManualEntry, lanAddresses } from './lan-discovery.js';
import { fetchManifest, statusFor, installArt, installLogic, uninstallLogic, uninstallArt, loadState, type AssetManifest } from './assets.js';
import type { GameManifest } from './assets.js';
import { loadSessions, createSession, renameSession, selectSession, deleteSession, activeSession, type Session } from './session.js';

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
  { id: 'gomoku', title: '五子棋', minSeats: 2, maxSeats: 2 },
  { id: 'reversi', title: '黑白棋', minSeats: 2, maxSeats: 2 },
  { id: 'connect4', title: '四子棋', minSeats: 2, maxSeats: 2 },
  { id: 'xiangqi', title: '中国象棋', minSeats: 2, maxSeats: 2 },
  { id: 'chess', title: '国际象棋', minSeats: 2, maxSeats: 2 },
];

const themes: Theme[] = [...BUILTIN_THEMES];
let theme: Theme = themes[0]!;
let manifest: AssetManifest | undefined;
let pendingGame: { id: string; title: string; minSeats: number; maxSeats: number } | undefined;

function initThemes() {
  const sel = $('theme') as HTMLSelectElement;
  sel.innerHTML = '';
  for (const t of themes) { const o = document.createElement('option'); o.value = t.id; o.textContent = t.title; sel.appendChild(o); }
  sel.onchange = () => { theme = themes.find((t) => t.id === sel.value) ?? themes[0]!; applyTheme(theme); try { localStorage.setItem('easy-engine:theme', theme.id); } catch { /* */ } };
  try { const saved = localStorage.getItem('easy-engine:theme'); if (saved) { const t = themes.find((x) => x.id === saved); if (t) { theme = t; sel.value = t.id; } } } catch { /* */ }
  applyTheme(theme);
}

function params() { return new URLSearchParams(location.search); }
function defaultServer(): string { return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/`; }
function serverUrl(): string { return ($('server') as HTMLInputElement).value.trim(); }
function httpBase(): string {
  const s = serverUrl();
  if (s) return s.replace(/^ws(s?):\/\//i, 'http$1://').replace(/\/?$/, '/');
  return `${location.protocol}//${location.host}/`;
}

/** Public room browser: lists every room on the server with who has joined; click to join with the
 *  active session. (GET <httpBase>rooms) */
async function refreshRooms() {
  const box = $('rooms'); const info = $('roomsInfo');
  info.textContent = '加载中…'; box.innerHTML = '';
  try {
    const res = await fetch(httpBase() + 'rooms');
    if (!res.ok) { info.textContent = '服务器没有 /rooms 接口（静态托管时正常）'; return; }
    const list = await res.json() as { name: string; game: string; title: string; seats: number; players: { seat: number; name: string; online: boolean }[]; full: boolean }[];
    info.textContent = list.length ? `${list.length} 个房间` : '还没有房间（点游戏开始后创建，或用下面“创建房间并加入”）';
    for (const r of list) {
      const el = document.createElement('div'); el.className = 'room';
      const mem = r.players.map((p) => `<span class="${p.online ? 'on' : 'off'}">${p.seat + 1}. ${p.name}${p.online ? '' : '(离线)'}</span>`).join('') || '<span class="off">空</span>';
      el.innerHTML = `<span class="rt">${r.name}</span><span class="rm">${r.title} · ${r.players.length}/${r.seats}</span><span class="mem">${mem}</span>`;
      const btn = document.createElement('button'); btn.className = 'small primary'; btn.textContent = r.full ? '观战' : '加入';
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

// ---------- sessions (top bar) ----------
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

function renderGames() {
  const wrap = $('games'); wrap.innerHTML = '';
  const statuses = manifest ? statusFor(manifest) : [];
  const games = (manifest?.games ?? BUILTIN_GAMES).map((g) => statuses.find((s) => s.game.id === g.id)?.game ?? ({ ...g, version: '', logic: { version: '', files: [] }, art: { version: '', files: [] } } as GameManifest));
  for (const g of games) {
    const st = statuses.find((s) => s.game.id === g.id);
    const el = document.createElement('div'); el.className = 'game';
    const artOk = st?.artInstalled ?? false;
    const logicRec = st?.logic;
    const logicOk = !!logicRec && !st?.logicUpdate;
    const badge = st?.canPlayLocal ? '<span class="badge ready">本地可玩</span>' : st?.canPlayOnline ? '<span class="badge ready">可联机</span>' : '<span class="badge">未下载</span>';
    el.innerHTML = `
      <div class="t"><span>${g.title}</span>${badge}</div>
      <div class="s">${g.minSeats}–${g.maxSeats} 人 · <code>${g.id}</code></div>
      <div class="vline"><span class="k">客户端资源</span><span class="ver">${artOk ? '已装' : '未装'}${st?.artUpdate && artOk ? ' → 有更新' : ''}</span></div>
      <div class="vline"><span class="k">逻辑包 (wasm)</span><span class="ver">${logicRec ? logicRec.version.slice(0, 8) : '未装'}${logicRec && st?.logicUpdate ? ' → ' + g.logic.version.slice(0, 8) : ''}</span></div>
      <div class="vline"><span class="k">大小</span><span class="ver">${fmtBytes(st?.logicBytes ?? 0)}</span></div>
      <div class="bar"><i class="pbar"></i></div>
      <div class="muted pmsg" style="min-height:16px"></div>
      <div class="row" style="margin:0">
        <button class="play small">${artOk ? '开始游戏' : '下载客户端资源并开始'}</button>
        <button class="logic small primary" ${!manifest || !st ? 'disabled' : ''}>${logicOk ? '逻辑包已装' : logicRec ? '更新逻辑包' : '下载逻辑包 (本地/回放)'}</button>
        <button class="un small ghost" ${!logicRec ? 'disabled' : ''}>卸载逻辑包</button>
      </div>`;
    const pbar = el.querySelector('.pbar') as HTMLElement;
    const pmsg = el.querySelector('.pmsg') as HTMLElement;
    const playBtn = el.querySelector('button.play') as HTMLButtonElement;
    const logicBtn = el.querySelector('button.logic') as HTMLButtonElement;
    const unBtn = el.querySelector('button.un') as HTMLButtonElement;
    playBtn.onclick = async () => {
      if (!artOk) {
        // One click: download the shared client art (needed to render any game), then open the lobby.
        if (!manifest?.art) return;
        playBtn.disabled = true;
        try {
          await installArt(manifest.art, (p) => {
            const pct = p.total ? Math.round((p.bytes / p.total) * 100) : 0;
            pbar.style.width = pct + '%';
            pmsg.textContent = `客户端资源下载中 ${p.filesDone}/${p.filesTotal} · ${pct}%`;
          });
          pmsg.textContent = '客户端资源已就绪';
          renderArtCard(); renderGames();
        } catch (e) { pmsg.textContent = '下载失败: ' + String(e); playBtn.disabled = false; return; }
      }
      openLobby({ id: g.id, title: g.title, minSeats: g.minSeats, maxSeats: g.maxSeats });
      if (!artOk) { const fresh = $('games').querySelector('.game button.play') as HTMLButtonElement | null; if (fresh) fresh.focus(); }
    };
    unBtn.onclick = async () => { await uninstallLogic(g.id); renderGames(); };
    logicBtn.onclick = async () => {
      if (!manifest) return; logicBtn.disabled = true;
      try {
        await installLogic(g, (p) => { const pct = p.total ? Math.round((p.bytes / p.total) * 100) : 0; pbar.style.width = pct + '%'; pmsg.textContent = `逻辑包下载中 ${p.filesDone}/${p.filesTotal} · ${pct}%`; });
        pmsg.textContent = '逻辑包已安装'; renderGames();
      } catch (e) { pmsg.textContent = '失败: ' + String(e); logicBtn.disabled = false; }
    };
    wrap.appendChild(el);
  }
}

// ---------- lobby: pick/create a room for a game, then join ----------
function openLobby(g: { id: string; title: string; minSeats: number; maxSeats: number }) {
  pendingGame = g;
  const panel = $('lobby') as HTMLElement;
  panel.classList.remove('hidden');
  $('lobbyTitle').textContent = `房间 · ${g.title}`;
  renderLobby();
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function renderLobby() {
  if (!pendingGame) return;
  const g = pendingGame;
  const srv = serverUrl();
  const ses = activeSession();
  $('lobbyWho').textContent = `当前角色：${ses.name}`;
  const roomInp = $('lobbyRoom') as HTMLInputElement;
  if (!roomInp.value) roomInp.value = 'room-' + Math.random().toString(36).slice(2, 6);
  // seat count: pick how many players the room holds (default = max(minSeats, 2) so 2 friends can play
  // games that allow more seats, while 1-seat blackjack still works).
  const seatSel = $('lobbySeats') as HTMLSelectElement;
  if (!seatSel.options.length) {
    for (let n = g.minSeats; n <= g.maxSeats; n++) { const o = document.createElement('option'); o.value = String(n); o.textContent = `${n} 人`; seatSel.appendChild(o); }
    seatSel.value = String(Math.min(g.maxSeats, Math.max(g.minSeats, 2)));
  }
  const seats = () => Number(seatSel.value) || g.maxSeats;
  // join online as the active session (keeps its own seat token per session+room)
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
    // local play needs the game's logic pack (wasm)
    const st = manifest ? statusFor(manifest).find((x) => x.game.id === g.id) : undefined;
    if (!st?.canPlayLocal) { $('lobbyMsg').textContent = '本地/单机需要先下载该游戏的逻辑包 (.wasm)。请点游戏卡片上的“下载逻辑包”。'; return; }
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
  renderSessions();
  void initManifest();
  initButtons();
  initJoinHost();
  initPackLoader();
  // probe /rooms when a game server is configured or when this page was served by the game server itself
  // (window.__EASY_SERVER__ is injected by games-server); a pure static preview has no /rooms endpoint.
  if (serverUrl() || (window as unknown as { __EASY_SERVER__?: number }).__EASY_SERVER__) void refreshRooms();
  const tp = params().get('theme-pack');
  if (tp) void loadExternalTheme(tp);
}
boot();
export { guestPageUrl, loadPackFile };
