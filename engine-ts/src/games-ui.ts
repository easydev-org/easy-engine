// Generic multiplayer client for ALL games. One page: pick a game, join a room, play over WebSocket.
// Rendering goes through the presentation layer (renderer.ts): the generic card-table renderer draws any
// game from its layout DSL + structured actions; a polished game can register a custom renderer.
import { NetClient } from './net.js';
import { loadWasmGame } from './cardengine/games/host.js';
import { draw, registerRenderer } from './renderer.js';
import type { GameView } from './cardengine/games/module.js';

const $ = (id: string) => document.getElementById(id)!;
const board = $('board');
const hud = $('hud');
const logEl = $('log');
function log(m: string) { const d = document.createElement('div'); d.textContent = m; logEl.appendChild(d); while (logEl.childElementCount > 30) logEl.removeChild(logEl.firstChild!); }
let view: GameView | undefined; let net: NetClient | undefined; let spectating = false; let gameId = 'blackjack';
// The renderer emits a raw intent message; this glue wraps it for whichever authority is active:
// remote (NetClient expects {type:'intent', msg}) or local .wasm host (host.send expects the message itself).
const sendIntent = (msg: Record<string, unknown>) => {
  if (net) { net.send({ type: 'intent', msg }); return; }
  const g = (window as any).__game;
  if (g && typeof g.send === 'function') g.send(msg);
};
const tokenKey = () => `easy-engine:game-seat:${gameId}:${new URLSearchParams(location.search).get('room') || 'lobby'}`;

function render() {
  if (!view) { board.innerHTML = '<div class="waiting">连接中…</div>'; return; }
  const v = view;
  hud.textContent = `${v.title} · ${v.seats.length} 人局 · 回合 ${v.turn.round} · ${v.turn.step}${(v as { spectator?: boolean }).spectator ? ' · 观战' : ''}`;
  draw(board, v, sendIntent);
}

function registerSW() { try { if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) void navigator.serviceWorker.register('./sw.js').catch(() => { /* */ }); } catch { /* */ } }
async function start() {
  registerSW();
  const params = new URLSearchParams(location.search);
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
    (window as any).__game = { get view() { return view; }, get local() { return true; }, send: (m: any) => host.send(m), registerRenderer, draw };
    log('本地 wasm 包已加载: ' + packUrl);
    return;
  }
  const server = params.get('server') || `ws://${location.hostname}:8096/`;
  const room = params.get('room') || 'lobby';
  gameId = params.get('game') || 'blackjack';
  spectating = params.get('spectate') === '1';
  const saved = (() => { try { return localStorage.getItem(tokenKey()) || undefined; } catch { return undefined; } })();
  net = new NetClient(server, {
    onOpen: () => net!.send(spectating ? { type: 'spectate', room } : { type: 'join', room, game: gameId, seats: Number(params.get('seats')) || undefined, ...(saved ? { token: saved } : {}) }),
    onState: (s) => {
      const st = s as any;
      if (st.type === 'joined') { if (st.token) { try { localStorage.setItem(tokenKey(), st.token); } catch { /* */ } } log(`座位 ${st.seat ?? '观战'} · ${st.game ?? ''}`); return; }
      if (st.type === 'error') { log('错误: ' + st.reason); return; }
      if (st.type === 'state' && st.seats) { view = st; render(); }
    },
    onError: (e) => log('错误: ' + JSON.stringify(e)),
    onClose: () => log('断开'),
  }, undefined, { autoReconnect: true, jitter: 0.3 });
  net.connect();
  (window as any).__game = { get view() { return view; }, get spectating() { return spectating; }, send: (m: any) => net!.send(m) };
  // expose renderer registration so a page can plug in a polished game renderer
  (window as any).__game.registerRenderer = registerRenderer;
  (window as any).__game.draw = draw;
}
start();
