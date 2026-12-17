import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import WebSocket from 'ws';
import { createGamesServer } from '../dist/server/games-server.js';
import { createWasmHost, createRemoteHost } from '../dist/cardengine/games/host.js';
import { registerWasmPacks } from '../dist/cardengine/games/wasm-registry.js';

// A LOCAL in-process .wasm authority and the REMOTE authoritative .wasm server, driven by the SAME intents,
// must produce the SAME view — proving the client is transport-agnostic and that the ONLY game artifact is
// the .wasm pack (no separate TS game on either side).

const PACKS = new URL('../../wasm-poc/wasm-packs', import.meta.url).pathname;
import { encodeControl, encodeIntent, decodeView, decodeControl, frameKind, FRAME_VIEW, FRAME_CONTROL } from '../dist/net-codec.js';
const netFactory = (url, handlers) => {
  const ws = new WebSocket(url);
  ws.on('open', () => handlers.onOpen?.());
  ws.on('message', (raw) => {
    const b = new Uint8Array(raw); const k = frameKind(b);
    try { if (k === FRAME_VIEW) handlers.onState?.(decodeView(b)); else if (k === FRAME_CONTROL) handlers.onState?.(decodeControl(b)); } catch { /* */ }
  });
  ws.on('error', (e) => handlers.onError?.(e));
  ws.on('close', () => handlers.onClose?.());
  return { connect() {}, send(m) { if (m.type === 'intent' && m.msg) ws.send(encodeIntent(m.msg)); else ws.send(encodeControl(m)); return true; }, get open() { return ws.readyState === 1; }, close() { ws.close(); } };
};

test('localfirst .wasm vs official .wasm server: same intents -> same view', async () => {
  process.env.GAMES_PACK_DIR = PACKS;
  await registerWasmPacks(PACKS);
  const bytes = readFileSync(`${PACKS}/blackjack.wasm`);

  // 1) LOCAL authority: the .wasm pack instantiated in-process
  const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
  let localView;
  const local = createWasmHost(instance, { seed: 42, seats: 1, seat: 0 }, { onView: (v) => { localView = v; } });

  // 2) REMOTE authority: the real games-server hosting the same .wasm pack
  const srv = createGamesServer(0);
  await srv.ready;
  const port = srv.server.address().port;
  let remoteView;
  const remote = createRemoteHost({ url: `ws://127.0.0.1:${port}/`, room: 'parity', gameId: 'blackjack', seats: 1, join: { seed: 42 } }, { onView: (v) => { remoteView = v; } }, netFactory);
  await new Promise((r) => setTimeout(r, 300));

  // 3) drive the SAME intent on both (stand -> resolves the round)
  local.send({ type: 'stand' });
  remote.send({ type: 'stand' });
  await new Promise((r) => setTimeout(r, 300));

  assert.equal(localView.game, 'blackjack');
  assert.equal(remoteView.game, 'blackjack');
  assert.deepEqual(localView.chips, remoteView.chips, 'same chips after the same intent');
  assert.deepEqual(localView.seats.map((s) => s.handCount), remoteView.seats.map((s) => s.handCount), 'same hand counts');

  local.close();
  remote.close();
  srv.wss.clients.forEach((c) => c.close());
  srv.server.close();
});
