import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadWasmPack } from '../dist/cardengine/games/wasm-registry.js';

// Regression: a wasm pack owns its state in linear memory, so EVERY room must get its own instance.
// (Previously all rooms shared one instance/gid and corrupted each other.)
const bytes = readFileSync(new URL('../../wasm-poc/blackjack.wasm', import.meta.url));

test('P0: two rooms of the same .wasm pack do not share state', async () => {
  const mod = await loadWasmPack(new URL('../../wasm-poc/blackjack.wasm', import.meta.url).pathname, { id: 'bj-iso', title: 'BJ', minSeats: 1, maxSeats: 4 });
  assert.ok(bytes.length > 0);
  const g1 = mod.create(1, 1);
  const g2 = mod.create(2, 1);
  assert.equal(mod.view(g1, 0).over, null);
  assert.equal(mod.view(g2, 0).over, null);
  // ending room 1 must NOT end room 2
  assert.equal(mod.intent(g1, { type: 'stand' }, 0), undefined);
  assert.ok(mod.view(g1, 0).over !== null, 'room 1 finished');
  assert.equal(mod.view(g2, 0).over, null, 'room 2 is untouched (independent wasm instance)');
});
