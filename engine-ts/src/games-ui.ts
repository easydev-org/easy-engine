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
import { candidatesForView, type ActionEvent } from './cardengine/ai/observation.js';
import { buildEvent } from './cardengine/ai/events.js';
import { pickHeuristicAction } from './cardengine/ai/bots.js';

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
let replayMode = false;
let localHost: { getLog?: () => { seat: number; msg: Record<string, unknown> }[]; replay?: (log: { seat: number; msg: Record<string, unknown> }[]) => void; close?: () => void } | undefined;
let lastReplay: { game: string; seed: number; seats: number; names: (string | null)[]; log: { seat: number; msg: Record<string, unknown> }[] } | undefined;
let restartGame: (() => void) | undefined;
const events: ActionEvent[] = [];
const sendIntent = (msg: Record<string, unknown>) => {
  // "restart" is not a game intent: it asks the authority (local host or server room) for a fresh round.
  if (msg.type === 'restart') { restartGame?.(); return; }
  if (net) { net.send({ type: 'intent', msg }); return; }
  const g = (window as any).__game;
  if (g && typeof g.send === 'function') g.send(msg);
};
// (local host: __game.send is wrapped to record generic events for the AI seats)

function setGameChrome() {
  const m = metaFor(gameId, { title: view?.title });
  const icon = $('gameIcon'); if (icon) icon.innerHTML = iconSvg(m.icon);
  const title = $('gameTitle'); if (title) title.textContent = m.title || view?.title || gameId;
  document.body.style.setProperty('--game', m.color);
  document.body.style.setProperty('--game-soft', m.soft);
  document.title = (m.title || gameId) + ' · easy-engine';
}

// Generic "last action per seat" from the shared action-event history (no per-game code): the cards an
// opponent just played, or a short label for passes/bids (过 / 不叫 / 1分 …).
let lastPlays: { seat: number; items?: { name?: string; rank?: string; suit?: string; kind?: string }[]; text?: string }[] = [];
function computeLastPlays(evs: ActionEvent[]): { seat: number; items?: { name?: string; rank?: string; suit?: string; kind?: string }[]; text?: string }[] {
  const by = new Map<number, { seat: number; items?: { name?: string; rank?: string; suit?: string; kind?: string }[]; text?: string }>();
  for (const e of evs.slice(-40)) {
    const t = String(e.type);
    if (e.items && e.items.length) by.set(e.seat, { seat: e.seat, items: e.items.map((c) => ({ name: c.name, rank: c.rank, suit: c.suit, kind: c.kind })) });
    else if (t === 'pass') by.set(e.seat, { seat: e.seat, text: '不出' });
    else if (t === 'bid' || t === 'bid1' || t === 'bid2' || t === 'bid3') by.set(e.seat, { seat: e.seat, text: t === 'bid' ? '叫分' : t.replace('bid', '') + '分' });
    else if (t === 'draw') by.set(e.seat, { seat: e.seat, text: '摸牌' });
    else if (t === 'play' || t === 'discard' || t === 'use') by.set(e.seat, { seat: e.seat, text: '出牌' });
    else by.set(e.seat, { seat: e.seat, text: t });
  }
  return [...by.values()];
}

function render() {
  if (replayMode) return; // replay viewer controls the board itself
  if (!view) { board.innerHTML = '<div class="waiting">连接中…</div>'; return; }
  setGameChrome();
  lastPlays = computeLastPlays(events);
  // show the room members' display names on the seat plates (the wasm view only knows P1/P2/P3…)
  const withNames = roomInfo ? { ...view, seats: view.seats.map((s) => { const m = roomInfo!.members.find((x) => x.seat === s.seat); return m?.joined ? { ...s, name: m.name } : s; }) } : view;
  const v = { ...withNames, lastPlays };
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
      if (st.type === 'replay') { for (const w of pendingReplayWaiters.slice()) { try { w(st); } catch { /* */ } } pendingReplayWaiters.length = 0; }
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
    const mBot = (m as { bot?: string | null }).bot;
    if (localRoom && mBot) {
      chip.className = 'member online bot';
      chip.textContent = `${m.seat + 1}. ${m.name}（AI）`;
    } else if (localRoom && !m.joined) {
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

let toastTimer: ReturnType<typeof setTimeout> | undefined;
/** Short-lived toast for rejected moves / rule errors. */
function showToast(msg: string): void {
  let el = document.getElementById('gameToast');
  if (!el) { el = document.createElement('div'); el.id = 'gameToast'; el.className = 'game-toast'; document.body.appendChild(el); }
  el.textContent = msg; el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el?.classList.remove('show'); }, 1800);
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
  // No floating "exit fullscreen" affordance: once in the game the table stays fullscreen; leaving is
  // done only through the top-bar back button / settings menu (or the system back key in the app shell).
  const setUi = () => { btn?.classList.toggle('active', isFs()); if (btn) btn.textContent = '⛶'; if (btn) btn.title = '全屏'; };
  const lockLandscape = () => { try { const so = screen.orientation as unknown as { lock?: (o: string) => Promise<void> }; if (so?.lock) void so.lock('landscape').catch(() => {}); } catch { /* */ } };
  const enter = async () => {
    document.body.classList.add('fs'); setUi();
    try { if (document.documentElement.requestFullscreen && !document.fullscreenElement) await document.documentElement.requestFullscreen(); } catch { /* pseudo-fs */ }
    lockLandscape();
    // let the layout settle then redraw the Pixi canvas at the new size
    try { window.dispatchEvent(new Event('resize')); } catch { /* */ }
  };
  const exit = async () => { // eslint-disable-line @typescript-eslint/no-unused-vars
    document.body.classList.remove('fs'); setUi();
    try { if (document.fullscreenElement) await document.exitFullscreen(); } catch { /* */ }
    try { const so = screen.orientation as unknown as { unlock?: () => void }; so?.unlock?.(); } catch { /* */ }
    try { window.dispatchEvent(new Event('resize')); } catch { /* */ }
  };
  if (btn) btn.onclick = () => { void enter(); };
  document.addEventListener('fullscreenchange', () => {
    // the user pressed Esc / system back: browsers force-leave real fullscreen — mirror the state
    if (!document.fullscreenElement && document.body.classList.contains('fs')) {
      if (!('ontouchstart' in window)) { document.body.classList.remove('fs'); setUi(); }
      else void enter(); // phone: immediately re-enter fullscreen
    }
  });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'f' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); void enter(); } });
  // Forced landscape: on a phone held upright, the page is shown rotated by CSS; the first touch also
  // asks the OS to lock the orientation to landscape (works where supported; silently ignored elsewhere).
  // On phones the game must be full-screen: the first user gesture (the only moment browsers allow
  // requestFullscreen) enters real fullscreen + locks landscape, so the phone status bar is hidden.
  // On a portrait phone the CSS already shows the page rotated 90° (forced landscape); body.fs then
  // hides the top bar too, leaving only the table + a small exit/back affordance.
  const isPhone = () => { try { return window.matchMedia?.('(max-width: 900px), (pointer: coarse)').matches ?? false; } catch { return false; } };
  // Android shell bridge: the game page is landscape + immersive full-screen; library/room stay portrait.
  type NativeShell = { setGameMode?: (on: boolean) => void };
  const nativeShell = (window as unknown as { EasyShell?: NativeShell }).EasyShell;
  const autoFullscreen = () => {
    if (nativeShell?.setGameMode) { nativeShell.setGameMode(true); return; }
    if (!isPhone() || isFs()) return;
    try { const so = screen.orientation as unknown as { lock?: (o: string) => Promise<void> }; if (so?.lock) void so.lock('landscape').catch(() => {}); } catch { /* */ }
    void enter();
  };
  window.addEventListener('pointerdown', autoFullscreen, { once: true, capture: true });
  window.addEventListener('touchstart', autoFullscreen, { once: true, passive: true, capture: true });
  if (nativeShell?.setGameMode) nativeShell.setGameMode(true);
  // leaving the game page (back link to the library): restore portrait + system bars
  window.addEventListener('pagehide', () => { try { nativeShell?.setGameMode?.(false); } catch { /* */ } });
  setUi();
}


// ====================================================================================================
// SETTINGS MENU — reconnect, save/load replay (recording), copy room code, fullscreen, leave.
// ====================================================================================================
interface ReplayFile { kind: 'easy-engine-replay'; version: 1; game: string; seed: number; seats: number; names: (string | null)[]; log: { seat: number; msg: Record<string, unknown> }[]; savedAt: number }

function replayFromLocal(): ReplayFile | undefined {
  const params = new URLSearchParams(location.search);
  const pack = params.get('pack');
  if (!pack || !localHost) return undefined;
  const log = localHost.getLog?.() ?? [];
  return { kind: 'easy-engine-replay', version: 1, game: gameId, seed: Number(params.get('seed') || 1), seats: Number(params.get('seats') || 2), names: [], log, savedAt: Date.now() };
}

function downloadReplay(data: ReplayFile): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  a.href = url; a.download = `easy-engine-replay-${data.game}-${stamp}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function closeModal(): void { document.getElementById('settingsModal')?.remove(); }

function openSettings(): void {
  if (document.getElementById('settingsModal')) return;
  const modal = document.createElement('div');
  modal.id = 'settingsModal'; modal.className = 'settings-scrim';
  const local = !!localHost;
  const online = !local && !!net;
  modal.innerHTML = `
    <div class="settings-box" role="dialog" aria-modal="true" aria-label="设置">
      <div class="settings-head">
        <h2>设置</h2>
        <button class="btn btn--icon btn--ghost" id="setClose" aria-label="关闭">✕</button>
      </div>
      <div class="settings-actions">
        ${online ? '<button class="btn btn--soft" id="setReconnect">重连服务器</button>' : ''}
        ${local ? '<button class="btn btn--soft" id="setRestartLocal">重新开始</button>' : ''}
        <button class="btn" id="setSaveReplay">保存录像</button>
        <button class="btn" id="setLoadReplay">打开录像</button>
        <button class="btn" id="setFullscreen">全屏（横屏）</button>
        ${online ? '<button class="btn btn--ghost" id="setLeave">离开房间</button>' : ''}
      </div>
      <div class="settings-note" id="setNote">${local ? '本地房间：录像包含本局的所有落子。' : '联机房间：录像从服务器获取（game + seed + 全部操作），可在任意设备回放。'}</div>
    </div>`;
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };
  document.body.appendChild(modal);
  const note = (t: string) => { const n = document.getElementById('setNote'); if (n) n.textContent = t; };
  (document.getElementById('setClose') as HTMLButtonElement).onclick = closeModal;
  (document.getElementById('setFullscreen') as HTMLButtonElement).onclick = () => { closeModal(); (document.getElementById('fsBtn') as HTMLButtonElement)?.click(); };
  const rec = document.getElementById('setReconnect') as HTMLButtonElement | null;
  if (rec) rec.onclick = () => {
    closeModal();
    if (spectating) { log('正在重新连接（观战）…'); if (net) { try { net.close(); } catch { /* */ } } location.reload(); return; }
    reconnectAsSession(); log('正在重新连接房间…');
  };
  const restart = document.getElementById('setRestartLocal') as HTMLButtonElement | null;
  if (restart) restart.onclick = () => {
    closeModal();
    if (localHost?.replay) { localHost.replay([]); log('已重新开始'); }
  };
  const leave = document.getElementById('setLeave') as HTMLButtonElement | null;
  if (leave) leave.onclick = () => { closeModal(); location.href = './shell.html'; };
  (document.getElementById('setSaveReplay') as HTMLButtonElement).onclick = async () => {
    try {
      if (local) {
        const data = replayFromLocal();
        if (!data) throw new Error('没有本地对局');
        downloadReplay(data); note(`已保存录像（${data.log.length} 步）`);
      } else if (online) {
        note('正在从服务器获取录像…');
        const data = await requestServerReplay();
        downloadReplay(data); note(`已保存录像（${data.log.length} 步）`);
      }
    } catch (e) { note('保存失败: ' + String(e)); }
  };
  (document.getElementById('setLoadReplay') as HTMLButtonElement).onclick = () => {
    closeModal(); openReplayFile();
  };
  // also allow exporting/importing the server log even mid-replay
}

// ---- online replay fetch: ask the server for the room's replayable record ----
function requestServerReplay(): Promise<ReplayFile> {
  return new Promise((resolve, reject) => {
    if (!net) { reject(new Error('未连接服务器')); return; }
    // wait for the 'replay' control frame on the net client state callback
    const onState = (st: { type?: string; ok?: boolean; game?: string; seed?: number; seats?: number; names?: string[]; log?: { seat: number; msg: Record<string, unknown> }[] }) => {
      if (st.type === 'replay') {
        resolve({ kind: 'easy-engine-replay', version: 1, game: String(st.game || gameId), seed: Number(st.seed || 1), seats: Number(st.seats || 2), names: (st.names || []) as (string | null)[], log: st.log || [], savedAt: Date.now() });
      }
    };
    pendingReplayWaiters.push(onState);
    net.send({ type: 'replay' });
    setTimeout(() => { const i = pendingReplayWaiters.indexOf(onState); if (i >= 0) pendingReplayWaiters.splice(i, 1); reject(new Error('timeout')); }, 5000);
  });
}
const pendingReplayWaiters: ((st: any) => void)[] = [];

// ---- replay viewer: load a .json replay file, rebuild the game locally (wasm pack), step through it ----
function openReplayFile(): void {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.json,application/json';
  inp.onchange = () => { const f = inp.files?.[0]; if (f) void startReplayFile(f); };
  inp.click();
}

async function startReplayFile(file: File): Promise<void> {
  try {
    const data = JSON.parse(await file.text()) as ReplayFile;
    if (!data || data.kind !== 'easy-engine-replay' || !Array.isArray(data.log)) throw new Error('不是有效的录像文件');
    await loadReplay(data);
  } catch (e) { log('录像加载失败: ' + String(e)); }
}

/** Rebuild a replay locally with the game's wasm pack and show a step/file-save bar. */
async function loadReplay(data: ReplayFile): Promise<void> {
  // need the game's wasm pack URL (served next to the app)
  const packUrl = new URL(`./packs/${data.game}.wasm`, location.href).href;
  let bytes: ArrayBuffer;
  try { const r = await fetch(packUrl); if (!r.ok) throw new Error('pack ' + r.status); bytes = await r.arrayBuffer(); } catch (e) { throw new Error('需要先下载该游戏的逻辑包: ' + String(e)); }
  const imports = { env: { abort: () => { throw new Error('wasm abort'); } } };
  const { instance } = await WebAssembly.instantiate(bytes, imports);
  const ex = instance.exports as unknown as { memory: WebAssembly.Memory; alloc(n: number): number; create(seed: number, seats: number): number; intent(gid: number, seat: number, p: number): number; gview(gid: number, seat: number): number };
  const enc = (s: string) => { const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(ex.memory.buffer).setUint32(p, b.length, true); new Uint8Array(ex.memory.buffer, p + 4, b.length).set(b); return p; };
  const gview = (seat: number) => { const rp = ex.gview(gid, seat); const len = new DataView(ex.memory.buffer).getUint32(rp, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(ex.memory.buffer, rp + 4, len))) as GameView; };
  let gid = ex.create(data.seed >>> 0, data.seats);
  replayMode = true;
  lastReplay = data;
  gameId = data.game;
  setGameChrome();
  let step = 0; let seatView = 0;
  const bar = document.createElement('div'); bar.id = 'replayBar'; bar.className = 'replay-bar';
  document.body.appendChild(bar);
  const refresh = () => {
    const v = gview(seatView);
    if (data.names?.length) v.seats = v.seats.map((s) => ({ ...s, name: (data.names[s.seat] || s.name) }));
    view = v; render();
    bar.innerHTML = `<b>录像</b><button class="btn btn--sm" id="rpPrev" ${step === 0 ? 'disabled' : ''}>◀ 上一步</button><span class="rp-n">${step}/${data.log.length}</span><button class="btn btn--sm" id="rpNext" ${step >= data.log.length ? 'disabled' : ''}>下一步 ▶</button><button class="btn btn--sm" id="rpPlay">播放</button><label class="muted">视角 <select id="rpSeat" class="sel">${data.seats && data.seats > 0 ? Array.from({ length: data.seats }, (_, i) => `<option value="${i}" ${i === seatView ? 'selected' : ''}>${(data.names?.[i] || `P${i + 1}`)}</option>`).join('') : ''}</select></label><button class="btn btn--sm btn--ghost" id="rpExit">退出录像</button>`;
    (bar.querySelector('#rpPrev') as HTMLButtonElement).onclick = () => { if (step > 0) { step--; rebuild(); } };
    (bar.querySelector('#rpNext') as HTMLButtonElement).onclick = () => { if (step < data.log.length) { step++; rebuild(); } };
    (bar.querySelector('#rpSeat') as HTMLSelectElement).onchange = (e) => { seatView = Number((e.target as HTMLSelectElement).value); refresh(); };
    (bar.querySelector('#rpExit') as HTMLButtonElement).onclick = () => { bar.remove(); replayMode = false; location.reload(); };
    const playBtn = bar.querySelector('#rpPlay') as HTMLButtonElement;
    let timer: number | undefined;
    playBtn.onclick = () => {
      if (timer) { clearInterval(timer); timer = undefined; playBtn.textContent = '播放'; return; }
      playBtn.textContent = '暂停';
      timer = window.setInterval(() => { if (step >= data.log.length) { clearInterval(timer); timer = undefined; playBtn.textContent = '播放'; return; } step++; rebuild(); }, 800);
    };
  };
  const rebuild = () => {
    gid = ex.create(data.seed >>> 0, data.seats);
    for (let i = 0; i < step; i++) { const e = data.log[i]!; ex.intent(gid, e.seat, enc(JSON.stringify(e.msg))); }
    refresh();
  };
  // hide the live board toolbar controls we don't need in replay
  refresh();
  log(`录像已加载：${data.game} · ${data.log.length} 步`);
}

function initSettings(): void {
  const btn = document.getElementById('settingsBtn');
  if (btn) btn.onclick = openSettings;
}

async function start() {
  registerPWA();
  initLogToggle();
  initFullscreen();
  initSettings();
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
    const isAiMode = params.get('ai') === '1';
    const joined: (string | null)[] = new Array(seats).fill(null);
    const bots: (string | null)[] = new Array(seats).fill(null);
    const me = activeSession();
    let activeSeat = isLocalRoom ? 0 : Math.max(0, Math.min(seats - 1, Number(params.get('seat') || 0)));
    if (isLocalRoom) {
      // restore the room screen's seats (only a full table can enter the game); fall back to creator
      try {
        const saved = JSON.parse(localStorage.getItem('easy-engine:localroom:' + room) || 'null');
        if (saved && Array.isArray(saved.joined) && saved.joined.length === seats) {
          for (let i = 0; i < seats; i++) joined[i] = saved.joined[i] ?? null;
          if (Array.isArray(saved.bots)) for (let i = 0; i < seats; i++) bots[i] = saved.bots[i] ?? null;
          if (typeof saved.activeSeat === 'number' && joined[saved.activeSeat]) activeSeat = saved.activeSeat;
        }
      } catch { /* */ }
      if (!joined.some(Boolean)) joined[0] = me.name;
      if (isAiMode) {
        // single-player vs AI always has AI seats: if the saved room state is missing (e.g. direct link,
        // cleared storage) fill every other seat with a heuristic bot so the game never stalls.
        joined[0] = joined[0] ?? me.name;
        for (let i = 1; i < seats; i++) { bots[i] = bots[i] ?? 'heuristic'; joined[i] = joined[i] ?? `AI ${i}`; }
      }
      const mine = joined.indexOf(me.name);
      if (mine >= 0 && !bots[mine]) activeSeat = mine;
    } else for (let i = 0; i < seats; i++) joined[i] = i === activeSeat ? me.name : `P${i + 1}`;
    let hostRef: typeof localHost;
    let botRunning = false;
    let botTimer: ReturnType<typeof setTimeout> | undefined;
    // AI PACING: bots think for a short, readable moment (~0.45–0.8s) before each move so the human can
    // follow what happened (an instant AI reply looked like a frozen/glitched screen).
    const AI_THINK_MS = 5000; // AI opponents wait ~5s between moves (readable, like a human thinking)
    // Decide the next AI seat that can move right now, or undefined when it is the human's turn / game over.
    type LocalHostAi = { viewFor?: (s: number) => GameView; sendAs?: (s: number, m: Record<string, unknown>) => boolean };
    const nextBotMove = (h: LocalHostAi): { botSeat: number; view: GameView; action: Record<string, unknown>; event: ActionEvent } | undefined => {
      const v0 = h.viewFor!(activeSeat);
      if (v0.over) return undefined;
      // who acts now? prompted seats first, else the turn actor
      const actors: number[] = [];
      for (let s = 0; s < seats; s++) { const v = h.viewFor!(s); if (!v.over && v.prompt?.yours) actors.push(s); }
      if (!actors.length) { const a = v0.turn?.actor; if (typeof a === 'number' && a >= 0 && a < seats) actors.push(a); }
      const botSeat = actors.find((s) => !!bots[s]);
      if (botSeat === undefined) return undefined;
      const vb = h.viewFor!(botSeat);
      const cands = candidatesForView(vb, gameId, events);
      if (!cands.length) return undefined;
      const pick = pickHeuristicAction(vb, cands, events, gameId);
      if (!pick) return undefined;
      for (const c of [pick, ...cands]) {
        if (c !== pick && c.key === pick.key) continue;
        // probe acceptance without committing: only sendAs mutates, so try in order until one is accepted
        if (h.sendAs!(botSeat, c.action)) return { botSeat, view: vb, action: c.action, event: buildEvent(vb, botSeat, c.action) };
      }
      return undefined;
    };
    // One AI step per timer tick (never a synchronous loop): the board visibly updates between moves.
    const scheduleBot = (delay = AI_THINK_MS) => {
      if (botTimer !== undefined) return;
      botTimer = setTimeout(() => { botTimer = undefined; runLocalBots(); }, delay);
    };
    const runLocalBots = () => {
      const h = hostRef as unknown as LocalHostAi | undefined;
      if (!h?.viewFor || !h?.sendAs) return;
      if (!bots.some(Boolean)) return;
      if (botRunning) return;
      botRunning = true;
      let moved = false;
      try {
        const mv = nextBotMove(h);
        if (mv) { moved = true; events.push(mv.event); if (events.length > 400) events.splice(0, events.length - 400); }
      } finally { botRunning = false; }
      // a bot move may have opened a new prompt for the human → reflect it in the current view
      try { const v = h.viewFor(activeSeat); view = v; refreshLocalRoom(); render(); } catch { /* */ }
      if (moved) scheduleBot(AI_THINK_MS);
    };
    const host = await loadWasmGame(packUrl, { seed, seats, seat: activeSeat }, {
      onView: (v) => { view = v; refreshLocalRoom(); render(); },
      onError: (e) => { log('错误: ' + e); showToast('不能这样出牌：' + e); },
      onClose: () => log('关闭'),
    });
    localHost = host as unknown as typeof localHost;
    hostRef = host;
    // wrap the local host's send so human moves are recorded in the shared event history
    const humanSend = (m: Record<string, unknown>) => {
      let pre: GameView | undefined; try { pre = (hostRef as unknown as { viewFor?: (s: number) => GameView })?.viewFor?.(activeSeat) ?? view; } catch { /* */ }
      host.send(m);
      events.push(buildEvent(pre, activeSeat, m));
      if (events.length > 400) events.splice(0, events.length - 400);
      // after a human move it is the AI seats' turn: let them play after a full 5s think pause
      if (bots.some(Boolean)) {
        if (botTimer !== undefined) { clearTimeout(botTimer); botTimer = undefined; }
        scheduleBot(AI_THINK_MS);
      }
    };
    function refreshLocalRoom(): void {
      if (!isLocalRoom) return; // direct seat view: no local room panel
      roomInfo = {
        room, game: gameId, seats,
        members: joined.map((n, i) => ({ seat: i, name: n ?? `P${i + 1}`, online: !!bots[i], joined: n !== null, bot: bots[i] ?? null } as never)),
      };
      renderMembers();
    }
    (window as any).__game = {
      get view() { return view; }, get local() { return true; }, get session() { return activeSession(); },
      get activeSeat() { return activeSeat; }, get joined() { return joined.slice(); }, get host() { return host; },
      get replay() { return replayFromLocal(); }, openSettings, loadReplay,
      send: (m: any) => humanSend(m), registerRenderer, draw,
      get localRoom() { return isLocalRoom; },
      get aiMode() { return isAiMode; },
      get bots() { return bots.slice(); },
      joinSeat: (seat: number, name?: string) => { if (!isLocalRoom || seat < 0 || seat >= seats || joined[seat]) return false; joined[seat] = name || activeSession().name; refreshLocalRoom(); return true; },
      setActiveSeat: (seat: number) => { if (!isLocalRoom || seat < 0 || seat >= seats || !joined[seat] || bots[seat]) return false; activeSeat = seat; host.setSeat?.(seat); refreshLocalRoom(); if (bots.some(Boolean)) scheduleBot(AI_THINK_MS); return true; },
    };
    restartGame = () => {
      // fresh round: re-create from scratch (new seed not required), clear AI history, let AI seats act
      events.length = 0; lastPlays = [];
      if (host.restart) host.restart();
      else if (host.replay) host.replay([]);
      try { view = (host as unknown as { viewFor?: (s: number) => GameView }).viewFor?.(activeSeat) ?? view; } catch { /* */ }
      refreshLocalRoom(); render();
      if (bots.some(Boolean)) scheduleBot(AI_THINK_MS);
    };
    refreshLocalRoom();
    if (isAiMode) log('单机对战 AI：你是座位 1，其余座位由启发式 AI 控制');
    else log('本地房间 ' + room + ' 已创建，等待玩家加入（点上方空位加入，然后切换视角）');
    if (bots.some(Boolean)) scheduleBot(AI_THINK_MS);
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
      if (st.type === 'replay') { for (const w of pendingReplayWaiters.slice()) { try { w(st); } catch { /* */ } } pendingReplayWaiters.length = 0; }
    },
    onError: (e) => log('错误: ' + JSON.stringify(e)),
    onClose: () => log('断开'),
  }, undefined, { autoReconnect: true, jitter: 0.3 });
  net.connect();
  restartGame = () => { net?.send({ type: 'restart' } as never); log('重新开始…'); };
  (window as any).__game = { get view() { return view; }, get spectating() { return spectating; }, get session() { return activeSession(); }, send: (m: any) => net!.send(m), reconnectAsSession, requestReplay: requestServerReplay, loadReplay, openSettings, get replay() { return lastReplay; }, registerRenderer, draw };
}
start();
