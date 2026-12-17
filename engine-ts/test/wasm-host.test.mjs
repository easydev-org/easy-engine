import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createWasmHost } from '../dist/cardengine/games/host.js';

const wasm = readFileSync(new URL('../../wasm-poc/blackjack.wasm', import.meta.url));

async function host(seed, seats, seat) {
  const { instance } = await WebAssembly.instantiate(wasm, { env: { abort: () => { throw new Error('abort'); } } });
  let view;
  const h = createWasmHost(instance, { seed, seats, seat }, { onView: (v) => { view = v; } });
  return { h, getView: () => view };
}

test('W4: a game .wasm loads as an EngineHost and emits a generic GameView', async () => {
  const { getView } = await host(1, 1, 0);
  const v = getView();
  assert.equal(v.game, 'blackjack');
  assert.equal(v.you, 0);
  assert.equal(v.seats.length, 1);
  assert.ok(Array.isArray(v.chips));
});

test('W4: intents drive the wasm and the view reaches game over', async () => {
  const { h, getView } = await host(7, 1, 0);
  h.send({ type: 'stand' });
  const v = getView();
  assert.equal(v.over !== null, true, 'round resolved to an over state');
});

test('W4: the wasm GameView is JSON-serializable and matches the TS view shape', async () => {
  const { getView } = await host(3, 2, 0);
  const v = getView();
  assert.doesNotThrow(() => JSON.stringify(v));
  for (const k of ['game', 'title', 'you', 'seats', 'table', 'chips', 'turn']) assert.ok(k in v, `has ${k}`);
  assert.equal(v.seats.length, 2);
});
