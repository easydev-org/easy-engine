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
// The game page is NOW the Pixi canvas only: there is no HTML game bar / side panel / log panel. A single
// small floating pill (menu) sits in the top-right corner over the canvas; everything else is drawn by Pixi.
let logEl: HTMLElement | null = null;
const logLines: string[] = [];
function log(m: string) {
  logLines.push(m); while (logLines.length > 60) logLines.shift();
  if (!logEl) logEl = document.getElementById('gameLog');
  if (logEl) { logEl.textContent = logLines.join('\n'); logEl.scrollTop = logEl.scrollHeight; }
}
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
  void iconSvg; void metaFor;
  document.body.classList.toggle('is-over', !!v.over);
  draw(board, v, sendIntent);
}



/** No top bar any more: the session switcher lives in the floating menu sheet (openMenu). */
function renderSessionBar() { refreshMenu(); }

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

/** The room roster is shown in the floating menu sheet (no side panel on the game page). */
function renderMembers() { refreshMenu(); }

let toastTimer: ReturnType<typeof setTimeout> | undefined;
/** Short-lived toast for rejected moves / rule errors. */
function showToast(msg: string): void {
  let el = document.getElementById('gameToast');
  if (!el) { el = document.createElement('div'); el.id = 'gameToast'; el.className = 'game-toast'; document.body.appendChild(el); }
  el.textContent = msg; el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el?.classList.remove('show'); }, 1800);
}

function initLogToggle() { /* log is part of the floating menu sheet */ }

/** The game page is a full-screen Pixi canvas: body.fs is set immediately and never toggled. The
 *  browser toolbar is visible only because a web page needs user activation to hide it, so the first
 *  tap/click requests real fullscreen once (optional) and locks landscape; the Android shell is told
 *  to switch to immersive landscape immediately. No exit-fullscreen control exists — leaving the game
 *  is done from the floating menu (back to library). */
function initFullscreen(): void {
  document.body.classList.add('fs');
  const lockLandscape = () => { try { const so = screen.orientation as unknown as { lock?: (o: string) => Promise<void> }; if (so?.lock) void so.lock('landscape').catch(() => {}); } catch { /* */ } };
  type NativeShell = { setGameMode?: (on: boolean) => void };
  const nativeShell = (window as unknown as { EasyShell?: NativeShell }).EasyShell;
  const tryRealFullscreen = () => {
    if (document.fullscreenElement) return;
    try { void document.documentElement.requestFullscreen?.().catch(() => {}); } catch { /* */ }
    lockLandscape();
  };
  if (nativeShell?.setGameMode) { nativeShell.setGameMode(true); document.body.classList.add('native-fs'); return; }
  // Standalone PWA / installed app is already fullscreen; in a tab, the first gesture hides the browser UI.
  const standalone = (() => { try { return window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true; } catch { return false; } })();
  if (!standalone) { window.addEventListener('pointerdown', tryRealFullscreen, { once: true, capture: true }); window.addEventListener('touchstart', tryRealFullscreen, { once: true, passive: true, capture: true }); }
  // Esc leaves real fullscreen (browser behaviour): re-enter so the game stays fullscreen.
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && !standalone) { /* next gesture re-enters */ } });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'f' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); tryRealFullscreen(); } if (ev.key === 'Escape' && isMenuOpen()) closeMenu(); });
  window.addEventListener('pagehide', () => { try { nativeShell?.setGameMode?.(false); } catch { /* */ } });
  window.dispatchEvent(new Event('resize'));
}

// ---- floating menu sheet (the only HTML chrome on the game page: back, sessions, room seats, log, settings) ----
let menuSheet: HTMLElement | null = null;
function isMenuOpen(): boolean { return !!menuSheet; }
function closeMenu(): void { menuSheet?.remove(); menuSheet = null; }
function refreshMenu(): void {
  // rebuild an open menu sheet so seats/sessions/log stay current
  if (menuSheet) { closeMenu(); openMenu(); }
  const badge = document.getElementById('menuSeat');
  if (badge) badge.textContent = currentSeatLabel();
}
function currentSeatLabel(): string {
  const g = (window as any).__game;
  if (!g) return '';
  if (g.local && typeof g.activeSeat === 'number') return `座位 ${g.activeSeat + 1}`;
  if (view && typeof view.you === 'number' && view.you >= 0) return `座位 ${view.you + 1}`;
  return '';
}
function openMenu(): void {
  if (menuSheet) return;
  const sheet = document.createElement('div'); sheet.id = 'menuSheet'; sheet.className = 'menu-sheet';
  const st = loadSessions(); const cur = activeSession();
  const g = (window as any).__game;
  const localRoom = !!g?.local && !!g?.localRoom;
  const m = metaFor(gameId, { title: view?.title });
  const seatChips = (roomInfo?.members ?? []).map((x) => {
    const mBot = (x as { bot?: string | null }).bot;
    if (localRoom && mBot) return `<span class="member online bot">${x.seat + 1}. ${escapeHtml(x.name)}（AI）</span>`;
    if (localRoom && !x.joined) return `<button class="member empty joinable" data-join="${x.seat}">${x.seat + 1}. 空位 ＋加入</button>`;
    if (localRoom && x.joined) { const act = g.activeSeat === x.seat; return `<button class="member online${act ? ' active' : ''}" data-seat="${x.seat}">${x.seat + 1}. ${escapeHtml(x.name)}${act ? ' · 当前' : ' · 切换'}</button>`; }
    return `<span class="member${x.joined ? (x.online ? ' online' : ' offline') : ' empty'}">${x.seat + 1}. ${x.joined ? escapeHtml(x.name) : '空位'}${x.joined && !x.online ? ' (离线)' : ''}</span>`;
  }).join('');
  sheet.innerHTML = `
    <div class="menu-card" role="dialog" aria-modal="true" aria-label="菜单">
      <div class="menu-head">
        <div class="menu-icon">${iconSvg(m.icon)}</div>
        <div class="menu-title"><b>${escapeHtml(m.title || view?.title || gameId)}</b>
          <small>${view ? `${view.seats.length} 人局 · 回合 ${view.turn.round} · ${escapeHtml(String(view.turn.step))}${(view as { spectator?: boolean }).spectator ? ' · 观战' : ''}` : ''}</small></div>
        <button class="btn btn--icon btn--ghost" id="menuClose" aria-label="关闭">✕</button>
      </div>
      <div class="menu-actions">
        <button class="btn btn--soft" id="menuBack">‹ 返回游戏库</button>
        ${localHost ? '<button class="btn" id="menuRestart">重新开始</button>' : ''}
        <button class="btn" id="menuSettings">设置 / 录像</button>
      </div>
      <div class="menu-section"><h4>角色</h4>
        <div class="menu-row"><select id="menuSession" class="sel">${st.list.map((s) => `<option value="${s.id}" ${s.id === cur.id ? 'selected' : ''}>${escapeHtml(s.name)}</option>`).join('')}</select>
        <button class="btn btn--sm" id="menuSessionNew">＋新角色</button></div>
      </div>
      ${roomInfo ? `<div class="menu-section"><h4>房间 ${escapeHtml(roomInfo.room)} · ${roomInfo.members.filter((x) => x.joined).length}/${roomInfo.seats}</h4><div class="menu-chips">${seatChips}</div>${localRoom ? '<div class="local-hint">点空位加入玩家，点已加入玩家切换视角</div>' : ''}</div>` : ''}
      <div class="menu-section"><h4>日志</h4><pre id="gameLog" class="menu-log"></pre></div>
    </div>`;
  sheet.onclick = (ev) => { if (ev.target === sheet) closeMenu(); };
  document.body.appendChild(sheet);
  menuSheet = sheet;
  logEl = sheet.querySelector('#gameLog') as HTMLElement | null;
  if (logEl) logEl.textContent = logLines.join('\n');
  (sheet.querySelector('#menuClose') as HTMLButtonElement).onclick = closeMenu;
  (sheet.querySelector('#menuBack') as HTMLButtonElement).onclick = () => { closeMenu(); location.href = './shell.html'; };
  const rs = sheet.querySelector('#menuRestart') as HTMLButtonElement | null;
  if (rs) rs.onclick = () => { closeMenu(); restartGame?.(); };
  (sheet.querySelector('#menuSettings') as HTMLButtonElement).onclick = () => { closeMenu(); openSettings(); };
  const sel = sheet.querySelector('#menuSession') as HTMLSelectElement;
  sel.onchange = () => {
    selectSession(sel.value); sessionId = sel.value;
    if (serverUrl && roomName && net) { reconnectAsSession(); }
    else if (g?.local && Array.isArray(g.joined)) { const nm = activeSession().name; const idx = g.joined.indexOf(nm); if (idx >= 0) g.setActiveSeat(idx); }
    refreshMenu();
  };
  (sheet.querySelector('#menuSessionNew') as HTMLButtonElement).onclick = () => {
    const name = (prompt('新角色名字（例如 朋友1 / 玩家2）', `玩家${loadSessions().list.length + 1}`) || '').trim();
    if (!name) return;
    const s = createSession(name); sessionId = s.id; selectSession(s.id);
    if (serverUrl && roomName && net) reconnectAsSession();
    refreshMenu();
  };
  sheet.querySelectorAll<HTMLElement>('[data-join]').forEach((el) => { el.onclick = () => { const seat = Number(el.dataset.join); const name = (prompt(`加入座位 ${seat + 1} 的玩家名字`, `玩家${loadSessions().list.length + 1}`) || '').trim(); if (!name) return; createSession(name, false); if (g.joinSeat(seat, name)) refreshMenu(); }; });
  sheet.querySelectorAll<HTMLElement>('[data-seat]').forEach((el) => { el.onclick = () => { const seat = Number(el.dataset.seat); if (g.activeSeat !== seat) { g.setActiveSeat(seat); refreshMenu(); } }; });
}
function escapeHtml(s: string): string { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!)); }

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
        ${online ? '<button class="btn btn--ghost" id="setLeave">离开房间</button>' : ''}
      </div>
      <div class="settings-note" id="setNote">${local ? '本地房间：录像包含本局的所有落子。' : '联机房间：录像从服务器获取（game + seed + 全部操作），可在任意设备回放。'}</div>
    </div>`;
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };
  document.body.appendChild(modal);
  const note = (t: string) => { const n = document.getElementById('setNote'); if (n) n.textContent = t; };
  (document.getElementById('setClose') as HTMLButtonElement).onclick = closeModal;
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
  const menuBtn = document.getElementById('menuBtn');
  if (menuBtn) menuBtn.onclick = (ev) => { ev.stopPropagation(); if (isMenuOpen()) closeMenu(); else openMenu(); };
  const badge = document.getElementById('settingsBtn');
  if (badge) badge.onclick = () => openSettings();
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
      get replay() { return replayFromLocal(); }, openSettings, openMenu, loadReplay,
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
  (window as any).__game = { get view() { return view; }, get spectating() { return spectating; }, get session() { return activeSession(); }, send: (m: any) => net!.send(m), reconnectAsSession, requestReplay: requestServerReplay, loadReplay, openSettings, openMenu, get replay() { return lastReplay; }, registerRenderer, draw };
}
start();
