import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { connect } from './_wire.mjs';

// Build a packs dir from the real blackjack.wasm, point the server at it, and prove a client can join and
// play the WASM-pack game through the authoritative server (pure .wasm pack, no TS module for it).
const dir = mkdtempSync(path.join(tmpdir(), 'packs-'));
const projWasm = new URL('../../wasm-poc/blackjack.wasm', import.meta.url);
copyFileSync(projWasm, path.join(dir, 'wpack.wasm'));
writeFileSync(path.join(dir, 'wpack.meta.json'), JSON.stringify({ id: 'wpack', title: 'Wasm Blackjack', minSeats: 1, maxSeats: 4 }));
process.env.GAMES_PACK_DIR = dir;

const { createGamesServer } = await import('../dist/server/games-server.js');
const { getGame } = await import('../dist/cardengine/games/module.js');

const { registerWasmPacks } = await import('../dist/cardengine/games/wasm-registry.js');
await registerWasmPacks(dir);

test('P0: the server registers a downloadable .wasm pack as a playable game', async () => {
  for (let i = 0; i < 30 && !getGame('wpack'); i++) await new Promise((r) => setTimeout(r, 50));
  const mod = getGame('wpack');
  assert.ok(mod, 'wpack registered from .wasm');
  assert.equal(mod.title, 'Wasm Blackjack');
  const g = mod.create(1, 1);
  assert.equal(mod.view(g, 0).game, 'blackjack');
});

test('P0: a client plays the WASM pack over the authoritative server', async () => {
  const srv = createGamesServer(0);
  await srv.ready;
  const port = srv.server.address().port;
  const c = connect(port);
  await c.open();
  c.send({ type: 'join', room: 'wp', game: 'wpack', seats: 1 });
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(c.msgs.some((m) => m.type === 'joined'), 'joined the wasm-pack room');
  assert.ok(c.msgs.some((m) => m.type === 'state' && m.game === 'blackjack'), 'server serves the wasm GameView');
  c.intent({ type: 'stand' });
  await new Promise((r) => setTimeout(r, 300));
  const last = [...c.msgs].reverse().find((m) => m.type === 'state');
  assert.ok(last && last.over !== null, 'intent applied by the wasm authority -> over');
  c.ws.close(); srv.wss.clients.forEach((x) => x.close()); srv.server.close();
});
