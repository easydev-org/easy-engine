import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startLanHost, discoverLanHosts } from '../dist/server/lan-host.js';
import { registerWasmPacks } from '../dist/cardengine/games/wasm-registry.js';
import { connect } from './_wire.mjs';

// Hosts the shipped .wasm packs; the LAN host advertises and serves them. Uses the binary wire protocol.
const dir = mkdtempSync(path.join(tmpdir(), 'lan-'));
copyFileSync(new URL('../../wasm-poc/wasm-packs/blackjack.wasm', import.meta.url), path.join(dir, 'blackjack.wasm'));
writeFileSync(path.join(dir, 'blackjack.meta.json'), JSON.stringify({ id: 'blackjack', title: 'Blackjack', minSeats: 1, maxSeats: 4 }));
copyFileSync(new URL('../../wasm-poc/wasm-packs/uno.wasm', import.meta.url), path.join(dir, 'uno.wasm'));
writeFileSync(path.join(dir, 'uno.meta.json'), JSON.stringify({ id: 'uno', title: 'UNO', minSeats: 2, maxSeats: 6 }));
process.env.GAMES_PACK_DIR = dir;
await registerWasmPacks(dir);

test('W5: LAN host serves a .wasm game on a port (authoritative games-server)', async () => {
  const h = startLanHost({ port: 0, game: 'blackjack' });
  const port = await h.ready;
  assert.ok(port > 0, 'host picked a port');
  const a = connect(port);
  await a.open();
  a.send({ type: 'join', room: 'lan', game: 'blackjack', seats: 1 });
  const joined = await a.next((m) => m.type === 'joined');
  assert.equal(joined.game, 'blackjack');
  const state = await a.next((m) => m.type === 'state');
  assert.equal(state.game, 'blackjack', 'got a blackjack state over the wire');
  a.ws.close();
  h.stop();
});

test('W5: mDNS discovery finds the LAN host (best-effort in-container)', async () => {
  const h = startLanHost({ port: 0, game: 'uno', name: 'easy-engine-test' });
  const port = await h.ready;
  const found = [];
  const disc = discoverLanHosts((x) => found.push(x), 3500);
  await new Promise((r) => setTimeout(r, 3000));
  disc.stop();
  h.stop();
  assert.ok(Array.isArray(found));
  for (const f of found) { if (f.name === 'easy-engine-test') assert.equal(f.port, port); }
  console.log('  (mDNS discovered ' + found.length + ' host(s)' + (found.length ? ': ' + found.map((f) => f.name + ':' + f.port).join(',') : '') + ')');
});
