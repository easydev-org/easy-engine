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

function registerSW() { try { if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) void navigator.serviceWorker.register('./sw.js').catch(() => { /* */ }); } catch { /* */ } }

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
  const title = document.createElement('b'); title.textContent = `房间 ${roomInfo.room} · ${roomInfo.members.filter((m) => m.joined).length}/${roomInfo.seats}`;
  bar.appendChild(title);
  for (const m of roomInfo.members) {
    const chip = document.createElement('span');
    chip.className = 'member' + (m.joined ? (m.online ? ' online' : ' offline') : ' empty');
    chip.textContent = m.joined ? `${m.seat + 1}. ${m.name}${m.online ? '' : ' (离线)'}` : `${m.seat + 1}. 空位`;
    bar.appendChild(chip);
  }
}

function initLogToggle() {
  const btn = document.getElementById('toggleLog');
  const logBox = logEl.closest('.panel') as HTMLElement | null;
  if (btn && logBox) btn.onclick = () => { logBox.classList.toggle('hidden'); };
}

async function start() {
  registerSW();
  initLogToggle();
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
    const seat = Number(params.get('seat') || 0);
    const seats = Number(params.get('seats') || 2);
    const seed = Number(params.get('seed') || 1);
    const host = await loadWasmGame(packUrl, { seed, seats, seat }, {
      onView: (v) => { view = v; render(); },
      onError: (e) => log('错误: ' + e),
      onClose: () => log('关闭'),
    });
    (window as any).__game = { get view() { return view; }, get local() { return true; }, get session() { return activeSession(); }, send: (m: any) => host.send(m), registerRenderer, draw };
    log('本地 wasm 包已加载: ' + packUrl);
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
function maybeEnablePixi(): void {
  try {
    const q = new URLSearchParams(location.search).get('renderer');
    const pref = q || localStorage.getItem('easy-engine:renderer');
    if (pref === 'pixi') void import('./renderer-pixi.js').then((m) => m.enablePixi()).catch((e) => console.warn('pixi renderer failed', e));
  } catch { /* */ }
}
maybeEnablePixi();
start();
