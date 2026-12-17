// Generic multiplayer client for ALL games — styled after Chogan: a slim game bar (back, icon, title,
// status, session switcher, log toggle), a play area that sizes the board to the window, and a side column
// with the public room roster and the log on wide screens. Rendering goes through the presentation layer
// (renderer.ts); a polished game can register a custom renderer.
//
// Sessions: ?session=<id> selects a local identity with its own seat token per server+room; the bar's
// session switcher re-joins the room as that identity.
import { NetClient } from './net.js';
import { loadWasmGame } from './cardengine/games/host.js';
import { draw, registerRenderer } from './renderer.js';
import type { GameView } from './cardengine/games/module.js';
import { loadSessions, createSession, selectSession, activeSession, getToken, setToken } from './session.js';
import { metaFor, iconSvg } from './game-meta.js';
import { registerPWA } from './pwa.js';

const $ = (id: string) => document.getElementById(id)!;
const board = $('board');
const hud = $('hud');
const logEl = $('log');
function log(m: string) { const d = document.createElement('div'); d.textContent = m; logEl.appendChild(d); while (logEl.childElementCount > 30) logEl.removeChild(logEl.firstChild!); }
let view: GameView | undefined; let net: NetClient | undefined; let spectating = false; let gameId = 'blackjack';
let roomInfo: { room: string; game: string; seats: number; members: { seat: number; name: string; online: boolean; joined: boolean }[] } | undefined;
let sessionId = '';
let serverUrl = '';
let roomName = '';
const sendIntent = (msg: Record<string, unknown>) => {
  if (net) { net.send({ type: 'intent', msg }); return; }
  const g = (window as any).__game;
  if (g && typeof g.send === 'function') g.send(msg);
};

function setGameChrome() {
  const m = metaFor(gameId, { title: view?.title });
  const icon = $('gameIcon'); if (icon) icon.innerHTML = iconSvg(m.icon);
  const title = $('gameTitle'); if (title) title.textContent = m.title || view?.title || gameId;
  document.body.style.setProperty('--game', m.color);
  document.body.style.setProperty('--game-soft', m.soft);
  document.title = (m.title || gameId) + ' · easy-engine';
}

function render() {
  if (!view) { board.innerHTML = '<div class="waiting">连接中…</div>'; return; }
  setGameChrome();
  // show the room members' display names on the seat plates (the wasm view only knows P1/P2/P3…)
  const v = roomInfo ? { ...view, seats: view.seats.map((s) => { const m = roomInfo!.members.find((x) => x.seat === s.seat); return m?.joined ? { ...s, name: m.name } : s; }) } : view;
  hud.textContent = `${v.seats.length} 人局 · 回合 ${v.turn.round} · ${v.turn.step}${(v as { spectator?: boolean }).spectator ? ' · 观战' : ''}`;
  document.body.classList.toggle('is-over', !!v.over);
  draw(board, v, sendIntent);
}



/** Top-bar session switcher: switching re-joins the room as that identity. */
function renderSessionBar() {
  const bar = document.getElementById('sessionbar');
  if (!bar) return;
  const st = loadSessions();
  const cur = activeSession();
  bar.innerHTML = '';
  const sel = document.createElement('select'); sel.className = 'sel'; sel.title = '当前角色';
  for (const s of st.list) { const o = document.createElement('option'); o.value = s.id; o.textContent = s.name; sel.appendChild(o); }
  sel.value = cur.id;
  sel.onchange = () => {
    selectSession(sel.value); sessionId = sel.value;
    if (serverUrl && roomName && net) { reconnectAsSession(); renderSessionBar(); }
    else { const g = (window as any).__game; if (g?.local && typeof g?.joined === 'object') { const nm = activeSession().name; const idx = (g.joined as (string | null)[]).indexOf(nm); if (idx >= 0) g.setActiveSeat(idx); renderMembers(); } }
    renderSessionBar();
  };
  bar.appendChild(sel);
  const add = document.createElement('button'); add.textContent = '＋新角色'; add.className = 'btn btn--sm';
  add.onclick = () => {
    const name = (prompt('新角色名字（例如 朋友1 / 玩家2）', `玩家${st.list.length + 1}`) || '').trim();
    if (!name) return;
    const s = createSession(name); sessionId = s.id; selectSession(s.id);
    if (serverUrl && roomName && net) reconnectAsSession();
    renderSessionBar();
  };
  bar.appendChild(add);
}

function reconnectAsSession() {
  if (spectating || !serverUrl) return;
  if (net) { try { net.close(); } catch { /* */ } }
  const saved = getToken(sessionId, serverUrl, roomName);
  const params = new URLSearchParams(location.search);
  const sid = sessionId;
  net = new NetClient(serverUrl, {
    onOpen: () => net!.send({ type: 'join', room: roomName, game: gameId, name: activeSession().name, seats: Number(params.get('seats')) || undefined, ...(saved ? { token: saved } : {}) }),
    onState: (s) => {
      const st = s as any;
      if (st.type === 'joined') { if (st.token) setToken(sid, serverUrl, roomName, st.token); log(`角色 ${activeSession().name} 入座 ${st.seat ?? '观战'} · ${st.game ?? ''}`); return; }
      if (st.type === 'error') { log('错误: ' + st.reason); return; }
      if (st.type === 'state' && st.seats) { view = st; render(); }
      if (st.type === 'room') { roomInfo = st as any; renderMembers(); }
    },
    onError: (e) => log('错误: ' + JSON.stringify(e)),
    onClose: () => log('断开'),
  }, undefined, { autoReconnect: false });
  net.connect();
}

/** Public room roster: shows everyone who has joined the room (seat, name, online). */
function renderMembers() {
  if (!roomInfo) return;
  const bar = document.getElementById('roommembers');
  if (!bar) return;
  bar.classList.remove('hidden');
  bar.innerHTML = '';
  const g = (window as any).__game;
  const localRoom = !!g?.local && !!g?.localRoom;
  const title = document.createElement('b'); title.textContent = `房间 ${roomInfo.room} · ${roomInfo.members.filter((m) => m.joined).length}/${roomInfo.seats}`;
  bar.appendChild(title);
  for (const m of roomInfo.members) {
    const chip = document.createElement('span');
    if (localRoom && !m.joined) {
      // empty seat in a LOCAL room: click to have the current identity join it
      chip.className = 'member empty joinable';
      chip.textContent = `${m.seat + 1}. 空位 ＋加入`;
      chip.title = '让当前角色加入这个座位';
      chip.onclick = (ev) => {
        ev.stopPropagation();
        const st = loadSessions();
        const name = (prompt(`加入座位 ${m.seat + 1} 的玩家名字`, `玩家${st.list.length + 1}`) || '').trim();
        if (!name) return;
        createSession(name, false);            // keep the current identity active; the new one is a seat player
        if (g.joinSeat(m.seat, name)) renderMembers();
      };
    } else if (localRoom && m.joined) {
      const active = g.activeSeat === m.seat;
      chip.className = 'member online' + (active ? ' active' : '');
      chip.textContent = `${m.seat + 1}. ${m.name}${active ? ' · 当前视角' : ' · 切换'}`;
      chip.title = active ? '当前视角' : '切换到这个玩家的视角';
      chip.onclick = (ev) => { ev.stopPropagation(); if (!active) { g.setActiveSeat(m.seat); renderSessionBar(); } };
    } else {
      chip.className = 'member' + (m.joined ? (m.online ? ' online' : ' offline') : ' empty');
      chip.textContent = m.joined ? `${m.seat + 1}. ${m.name}${m.online ? '' : ' (离线)'}` : `${m.seat + 1}. 空位`;
    }
    bar.appendChild(chip);
  }
  if (localRoom) {
    const hint = document.createElement('span'); hint.className = 'local-hint';
    hint.textContent = '本地房间：点空位加入玩家，点已加入玩家切换视角';
    bar.appendChild(hint);
  }
}

function initLogToggle() {
  const btn = document.getElementById('toggleLog');
  const logBox = logEl.closest('.panel') as HTMLElement | null;
  if (btn && logBox) btn.onclick = () => { logBox.classList.toggle('hidden'); };
}

/** Fullscreen for the game board: real Fullscreen API when available (desktop/Android), otherwise a
 *  CSS pseudo-fullscreen (iOS Safari has no element fullscreen). In fullscreen we try to lock landscape
 *  for better use of the 16:9 table (silently ignored where unsupported). */
function initFullscreen(): void {
  const btn = document.getElementById('fsBtn');
  const isFs = () => document.body.classList.contains('fs');
  const setUi = () => { btn?.classList.toggle('active', isFs()); if (btn) btn.textContent = isFs() ? '⤢' : '⛶'; if (btn) btn.title = isFs() ? '退出全屏' : '全屏'; try { const f = document.getElementById('fsExit'); if (f) f.style.display = isFs() ? 'flex' : 'none'; } catch { /* */ } };
  const lockLandscape = () => { try { const so = screen.orientation as unknown as { lock?: (o: string) => Promise<void> }; if (so?.lock) void so.lock('landscape').catch(() => {}); } catch { /* */ } };
  const enter = async () => {
    document.body.classList.add('fs'); setUi();
    try { if (document.documentElement.requestFullscreen && !document.fullscreenElement) await document.documentElement.requestFullscreen(); } catch { /* pseudo-fs */ }
    lockLandscape();
    // let the layout settle then redraw the Pixi canvas at the new size
    try { window.dispatchEvent(new Event('resize')); } catch { /* */ }
  };
  const exit = async () => {
    document.body.classList.remove('fs'); setUi();
    try { if (document.fullscreenElement) await document.exitFullscreen(); } catch { /* */ }
    try { const so = screen.orientation as unknown as { unlock?: () => void }; so?.unlock?.(); } catch { /* */ }
    try { window.dispatchEvent(new Event('resize')); } catch { /* */ }
  };
  // floating exit button shown only in fullscreen (the bar is hidden there)
  let floatBtn: HTMLButtonElement | null = null;
  const ensureFloat = () => {
    if (floatBtn) return floatBtn;
    floatBtn = document.createElement('button');
    floatBtn.id = 'fsExit'; floatBtn.textContent = '⤢ 退出全屏'; floatBtn.title = '退出全屏 (Esc)';
    floatBtn.onclick = () => void exit();
    document.body.appendChild(floatBtn);
    return floatBtn;
  };
  if (btn) btn.onclick = () => { if (isFs()) void exit(); else void enter(); };
  const syncFloat = () => { const f = ensureFloat(); f.style.display = isFs() ? 'flex' : 'none'; };
  document.addEventListener('fullscreenchange', () => {
    // leaving fullscreen with Esc/back must also drop pseudo-fs state
    if (!document.fullscreenElement && document.body.classList.contains('fs') && !('ontouchstart' in window)) { document.body.classList.remove('fs'); setUi(); }
  });
  ensureFloat(); syncFloat();
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && isFs()) void exit(); if (ev.key === 'f' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); if (isFs()) void exit(); else void enter(); } });
  setUi();
}

async function start() {
  registerPWA();
  initLogToggle();
  initFullscreen();
  const params = new URLSearchParams(location.search);
  const sessions = loadSessions();
  const pSess = params.get('session');
  if (pSess && sessions.list.some((s) => s.id === pSess)) selectSession(pSess);
  sessionId = activeSession().id;
  gameId = params.get('game') || (params.get('pack') ? String(params.get('pack')).replace(/^.*\/([^/]+)\.wasm.*$/, '$1') : 'blackjack');
  setGameChrome();
  renderSessionBar();

  const packUrl = params.get('pack');
  if (packUrl) {
    const seats = Number(params.get('seats') || 2);
    const seed = Number(params.get('seed') || 1);
    const room = params.get('room') || ('local-' + Math.random().toString(36).slice(2, 6));
    // LOCAL ROOM (created from the shell lobby, ?localroom=1): players are local identities that JOIN
    // seats — only the creator starts joined; an empty seat can be joined (prompt for a new local
    // identity) and the viewpoint can only switch to a JOINED seat.
    // Direct links (?pack=...&seat=N without localroom) keep the simple fixed-seat view.
    const isLocalRoom = params.get('localroom') === '1';
    const joined: (string | null)[] = new Array(seats).fill(null);
    const me = activeSession();
    let activeSeat = isLocalRoom ? 0 : Math.max(0, Math.min(seats - 1, Number(params.get('seat') || 0)));
    if (isLocalRoom) joined[0] = me.name;
    else for (let i = 0; i < seats; i++) joined[i] = i === activeSeat ? me.name : `P${i + 1}`;
    const host = await loadWasmGame(packUrl, { seed, seats, seat: activeSeat }, {
      onView: (v) => { view = v; refreshLocalRoom(); render(); },
      onError: (e) => log('错误: ' + e),
      onClose: () => log('关闭'),
    });
    function refreshLocalRoom(): void {
      if (!isLocalRoom) return; // direct seat view: no local room panel
      roomInfo = {
        room, game: gameId, seats,
        members: joined.map((n, i) => ({ seat: i, name: n ?? `P${i + 1}`, online: false, joined: n !== null })),
      };
      renderMembers();
    }
    (window as any).__game = {
      get view() { return view; }, get local() { return true; }, get session() { return activeSession(); },
      get activeSeat() { return activeSeat; }, get joined() { return joined.slice(); }, get host() { return host; },
      send: (m: any) => host.send(m), registerRenderer, draw,
      get localRoom() { return isLocalRoom; },
      joinSeat: (seat: number, name?: string) => { if (!isLocalRoom || seat < 0 || seat >= seats || joined[seat]) return false; joined[seat] = name || activeSession().name; refreshLocalRoom(); return true; },
      setActiveSeat: (seat: number) => { if (!isLocalRoom || seat < 0 || seat >= seats || !joined[seat]) return false; activeSeat = seat; host.setSeat?.(seat); refreshLocalRoom(); return true; },
    };
    refreshLocalRoom();
    log('本地房间 ' + room + ' 已创建，等待玩家加入（点上方空位加入，然后切换视角）');
    return;
  }
  serverUrl = params.get('server') || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/`;
  roomName = params.get('room') || 'lobby';
  spectating = params.get('spectate') === '1';
  const saved = getToken(sessionId, serverUrl, roomName);
  net = new NetClient(serverUrl, {
    onOpen: () => net!.send(spectating ? { type: 'spectate', room: roomName } : { type: 'join', room: roomName, game: gameId, name: activeSession().name, seats: Number(params.get('seats')) || undefined, ...(saved ? { token: saved } : {}) }),
    onState: (s) => {
      const st = s as any;
      if (st.type === 'joined') { if (st.token) setToken(sessionId, serverUrl, roomName, st.token); log(`角色 ${activeSession().name} 入座 ${st.seat ?? '观战'} · ${st.game ?? ''}`); return; }
      if (st.type === 'error') { log('错误: ' + st.reason); return; }
      if (st.type === 'state' && st.seats) { view = st; render(); }
      if (st.type === 'room') { roomInfo = st as any; renderMembers(); }
    },
    onError: (e) => log('错误: ' + JSON.stringify(e)),
    onClose: () => log('断开'),
  }, undefined, { autoReconnect: true, jitter: 0.3 });
  net.connect();
  (window as any).__game = { get view() { return view; }, get spectating() { return spectating; }, get session() { return activeSession(); }, send: (m: any) => net!.send(m), reconnectAsSession, registerRenderer, draw };
}
start();
