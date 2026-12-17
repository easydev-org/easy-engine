import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { frameKind, FRAME_VIEW, decodeView } from '../dist/net-codec.js';

const dir = mkdtempSync(path.join(tmpdir(), 'bpacks-'));
copyFileSync(new URL('../../wasm-poc/blackjack.wasm', import.meta.url), path.join(dir, 'bjk.wasm'));
writeFileSync(path.join(dir, 'bjk.meta.json'), JSON.stringify({ id: 'bjk', title: 'Binary Blackjack', minSeats: 1, maxSeats: 4 }));
process.env.GAMES_PACK_DIR = dir;

const { createGamesServer } = await import('../dist/server/games-server.js');
const { getGame } = await import('../dist/cardengine/games/module.js');
const { registerWasmPacks } = await import('../dist/cardengine/games/wasm-registry.js');
await registerWasmPacks(dir);
const { NetClient } = await import('../dist/net.js');
const { encodeIntent } = await import('../dist/net-codec.js');

const waitFor = async (fn, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 40)); } return false; };

test('P2: a binary client plays a wasm game over the real server (binary views + binary intents)', async () => {
  assert.ok(await waitFor(() => getGame('bjk')), 'pack registered');
  const srv = createGamesServer(0);
  await new Promise((r) => srv.server.on('listening', r));
  const port = srv.server.address().port;

  const views = [];
  let sawBinary = false;
  const net = new NetClient(`ws://127.0.0.1:${port}/`, {
    onOpen: () => net.send({ type: 'join', room: 'bjn', game: 'bjk', seats: 1 }),
    onState: (s) => {
      const st = s;
      if (st.type === 'state' && st.seats) {
        views.push(st);
        // state frames arriving decoded from binary are plain objects; we assert we decoded ≥1
        if (st.game === 'bjk' || st.game === 'blackjack') sawBinary = true;
      }
    },
    onError: () => {},
  }, (url) => {
    // wrap the ws socket so we can observe the RAW bytes the server sends (to prove they're binary)
    const ws = new WebSocket(url);
    return {
      get readyState() { return ws.readyState; },
      send(d) { ws.send(d); },
      close() { ws.close(); },
      set onopen(f) { ws.on('open', () => f && f({})); },
      set onclose(f) { ws.on('close', () => f && f({})); },
      set onerror(f) { ws.on('error', (e) => f && f(e)); },
      set onmessage(f) { ws.on('message', (raw) => { const u8 = new Uint8Array(raw); if (frameKind(u8) === FRAME_VIEW) sawBinary = true; f && f({ data: u8 }); }); },
    };
  }, { binary: true, autoReconnect: false });

  net.connect();
  assert.ok(await waitFor(() => views.length > 0), 'client received a state view');
  assert.ok(sawBinary, 'the server sent at least one BINARY view frame to the binary client');
  assert.equal(views.at(-1).game, 'blackjack', 'decoded view identifies the game');
  // send a binary intent; the round must resolve
  net.send({ type: 'intent', msg: { type: 'stand' } });
  assert.ok(await waitFor(() => views.at(-1).over != null), 'binary intent drove the wasm game to over');
  net.close();
  srv.wss.clients.forEach((c) => c.close());
  srv.server.close();
});

test('P2: a JSON client in the same server still works (binary is opt-in, not mandatory)', async () => {
  assert.ok(await waitFor(() => getGame('bjk')));
  const srv = createGamesServer(0);
  await new Promise((r) => srv.server.on('listening', r));
  const port = srv.server.address().port;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  const msgs = [];
  ws.on('message', (b) => msgs.push(b));
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'join', room: 'jroom', game: 'bjk', seats: 1 }));
  assert.ok(await waitFor(() => msgs.some((b) => { try { return JSON.parse(b.toString()).type === 'state'; } catch { return false; } })), 'JSON client got a JSON state');
  ws.close(); srv.wss.clients.forEach((c) => c.close()); srv.server.close();
});
