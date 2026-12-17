import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { frameKind, FRAME_VIEW, FRAME_CONTROL } from '../dist/net-codec.js';
import { connect } from './_wire.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'bpacks-'));
copyFileSync(new URL('../../wasm-poc/blackjack.wasm', import.meta.url), path.join(dir, 'bjk.wasm'));
writeFileSync(path.join(dir, 'bjk.meta.json'), JSON.stringify({ id: 'bjk', title: 'Binary Blackjack', minSeats: 1, maxSeats: 4 }));
process.env.GAMES_PACK_DIR = dir;

const { createGamesServer } = await import('../dist/server/games-server.js');
const { getGame } = await import('../dist/cardengine/games/module.js');
const { registerWasmPacks } = await import('../dist/cardengine/games/wasm-registry.js');
await registerWasmPacks(dir);
const { NetClient } = await import('../dist/net.js');

const waitFor = async (fn, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 40)); } return false; };

test('P2: the NetClient speaks ONLY binary frames to the real server (views in, intents out)', async () => {
  assert.ok(await waitFor(() => getGame('bjk')), 'pack registered');
  const srv = createGamesServer(0);
  await srv.ready;
  const port = srv.server.address().port;

  const views = [];
  let sawViewFrame = false; let sawControlFrame = false;
  const net = new NetClient(`ws://127.0.0.1:${port}/`, {
    onOpen: () => net.send({ type: 'join', room: 'bjn', game: 'bjk', seats: 1 }),
    onState: (s) => { if (s.type === 'state' && s.seats) views.push(s); },
    onError: () => {},
  }, (url) => {
    const ws = new WebSocket(url);
    return {
      get readyState() { return ws.readyState; },
      send(d) { ws.send(d); },
      close() { ws.close(); },
      set onopen(f) { ws.on('open', () => f && f({})); },
      set onclose(f) { ws.on('close', () => f && f({})); },
      set onerror(f) { ws.on('error', (e) => f && f(e)); },
      set onmessage(f) {
        ws.on('message', (raw) => {
          const u8 = new Uint8Array(raw);
          const k = frameKind(u8);
          if (k === FRAME_VIEW) sawViewFrame = true;
          else if (k === FRAME_CONTROL) sawControlFrame = true;
          f && f({ data: u8 });
        });
      },
    };
  }, { autoReconnect: false });

  net.connect();
  assert.ok(await waitFor(() => views.length > 0), 'client received a state view');
  assert.ok(sawControlFrame, 'the server sent the join reply as a CONTROL frame');
  assert.ok(sawViewFrame, 'the server sent the state as a VIEW frame');
  assert.equal(views.at(-1).game, 'blackjack');
  net.send({ type: 'intent', msg: { type: 'stand' } });
  assert.ok(await waitFor(() => views.at(-1).over != null), 'binary intent drove the wasm game to over');
  net.close();
  srv.wss.clients.forEach((c) => c.close());
  srv.server.close();
});

test('P2: a raw client that speaks the binary wire protocol plays directly', async () => {
  assert.ok(await waitFor(() => getGame('bjk')));
  const srv = createGamesServer(0);
  await srv.ready;
  const port = srv.server.address().port;
  const c = connect(port);
  await c.open();
  c.send({ type: 'join', room: 'raw', game: 'bjk', seats: 1 });
  assert.ok(await waitFor(() => c.msgs.some((m) => m.type === 'state' && m.seats)), 'got a binary view');
  c.intent({ type: 'stand' });
  assert.ok(await waitFor(() => [...c.msgs].reverse().find((m) => m.type === 'state')?.over != null), 'binary intent applied');
  c.ws.close(); srv.wss.clients.forEach((x) => x.close()); srv.server.close();
});
