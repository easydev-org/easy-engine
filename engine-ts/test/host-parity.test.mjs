import test from 'node:test';
import assert from 'node:assert/strict';
import { createGamesServer } from '../dist/server/games-server.js';
import { createLocalHost, createRemoteHost } from '../dist/cardengine/games/host.js';
import { getGame } from '../dist/cardengine/games/module.js';
import '../dist/server/games-server.js';
import WebSocket from 'ws';

// A local in-process authority and a remote WebSocket authority, driven by the SAME intents, must produce
// the SAME game view — proving a client is transport-agnostic (localfirst ↔ official server are swappable).

const netFactory = (url, handlers) => {
  const ws = new WebSocket(url);
  ws.on('open', () => handlers.onOpen?.());
  ws.on('message', (b) => handlers.onState?.(JSON.parse(b.toString())));
  ws.on('error', (e) => handlers.onError?.(e));
  ws.on('close', () => handlers.onClose?.());
  return { connect() {}, send(m) { ws.send(JSON.stringify(m)); return true; }, get open() { return ws.readyState === 1; }, close() { ws.close(); } };
};

test('localfirst vs official: the same intents yield the same view (transport-agnostic)', async () => {
  // 1) LOCAL authority
  let localView;
  const local = createLocalHost({ gameId: 'uno', seed: 42, seats: 2, seat: 0 }, { onView: (v) => { localView = v; } });

  // 2) REMOTE authority (a real games-server on an ephemeral port)
  const srv = createGamesServer(0);
  await new Promise((r) => srv.server.on('listening', r));
  const port = srv.server.address().port;
  let remoteView;
  const remote = createRemoteHost({ url: `ws://127.0.0.1:${port}/`, room: 'parity', gameId: 'uno', seats: 2, join: { seed: 42 } }, { onView: (v) => { remoteView = v; } }, netFactory);
  await new Promise((r) => setTimeout(r, 300)); // connect + initial view

  // 3) drive the SAME intent on both (draw -> advances turn)
  const draw = { type: 'draw' };
  local.send(draw);
  remote.send(draw);
  await new Promise((r) => setTimeout(r, 300));

  // both are UNO seat-0 views; compare the stable, public fields
  assert.equal(localView.game, 'uno');
  assert.equal(remoteView.game, 'uno');
  assert.equal(localView.seats.length, remoteView.seats.length, 'same seat count');
  assert.deepEqual(
    localView.seats.map((s) => s.handCount),
    remoteView.seats.map((s) => s.handCount),
    'same hand counts after the same intent',
  );
  assert.deepEqual(localView.table.map((c) => c.name), remoteView.table.map((c) => c.name), 'same table card');

  local.close();
  remote.close();
  srv.wss.clients.forEach((c) => c.close());
  srv.server.close();
});
