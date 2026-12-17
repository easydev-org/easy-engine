import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { wasmGameModule, verifyReplay } from '../dist/cardengine/games/wasm-module.js';

const bytes = readFileSync(new URL('../../wasm-poc/blackjack.wasm', import.meta.url));

async function loadModule() {
  const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
  return wasmGameModule(instance, { id: 'wblackjack', title: 'Blackjack (wasm)', minSeats: 1, maxSeats: 4 });
}

test('W6: a .wasm pack implements GameModule and runs create/view/intent', async () => {
  const mod = await loadModule();
  const g = mod.create(7, 1);
  const v0 = mod.view(g, 0);
  assert.equal(v0.game, 'blackjack');
  assert.equal(v0.over, null);
  const err = mod.intent(g, { type: 'stand' }, 0);
  assert.equal(err, undefined, 'intent accepted by the wasm authority');
  const v1 = mod.view(g, 0);
  assert.ok(v1.over !== null, 'round resolved to game-over');
});

test('W6 anti-cheat: replaying the authoritative intent log reproduces the same final view', async () => {
  const mod = await loadModule();
  const g = mod.create(3, 1);
  const log = [];
  const before = mod.view(g, 0);
  mod.intent(g, { type: 'stand' }, 0);
  // reconstruct the log the adapter recorded
  const live = mod.view(g, 0);
  log.push({ seat: 0, msg: { type: 'stand' } });
  const replayed = await verifyReplay(bytes, 3, 1, log);
  assert.equal(replayed.over.text, live.over.text, 'replayed outcome equals the authoritative one');
  assert.deepEqual(replayed.chips, live.chips, 'chips match after replay');
  void before;
});

test('W6: an illegal intent is rejected by the wasm authority (out-of-turn)', async () => {
  const mod = await loadModule();
  const g = mod.create(5, 2);
  // seat 1 tries to act while it is seat 0’s turn
  const err = mod.intent(g, { type: 'stand' }, 1);
  assert.ok(typeof err === 'string', 'rejected: ' + err);
});
