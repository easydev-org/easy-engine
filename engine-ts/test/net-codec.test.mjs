import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeView, decodeView, encodeIntent, decodeIntent, encodeValue, decodeValue, frameKind, FRAME_VIEW, FRAME_INTENT } from '../dist/net-codec.js';
import '../dist/cardengine/games/register-all.js';
import { getGame, listGames } from '../dist/cardengine/games/module.js';

const deepEqual = (a, b, path = '') => {
  if (a === b) return;
  if (typeof a !== typeof b) throw new Error(`type mismatch at ${path}: ${typeof a} vs ${typeof b}`);
  if (a && b && typeof a === 'object') {
    const ka = Object.keys(a), kb = Object.keys(b);
    assert.deepEqual(ka, kb, `keys at ${path}`);
    for (const k of ka) deepEqual(a[k], b[k], path + '.' + k);
    return;
  }
  assert.equal(a, b, `value at ${path}`);
};

test('P2: primitive values round-trip losslessly (including JS number edge cases)', () => {
  const cases = [null, true, false, 0, 1, -1, 2147483647, -2147483648, 2147483648, 3.14159, -0.5, 1e300, '', 'hello', '中文 unicode 🎴', [], {}, [1, 'a', null, true, { x: [1, 2, 3] }], { a: { b: { c: [1, 2, 3] } } }];
  for (const c of cases) deepEqual(decodeValue(encodeValue(c)), c, JSON.stringify(c));
});

test('P2: every frame is tagged and versioned', () => {
  const v = encodeView({ game: 'x' });
  const i = encodeIntent({ type: 'stand' });
  assert.equal(frameKind(v), FRAME_VIEW);
  assert.equal(frameKind(i), FRAME_INTENT);
  assert.equal(frameKind(new Uint8Array([9, 9])), -1);
});

test('P2: a real GameView from EVERY game round-trips through binary without loss', async () => {
  for (const { id, minSeats } of listGames()) {
    const mod = getGame(id);
    for (const seat of [0, null]) {
      const g = mod.create(11, minSeats);
      const view = mod.view(g, seat);
      const bin = encodeView(view);
      const back = decodeView(bin);
      deepEqual(back, view, `${id}/seat=${seat}`);
      // and it must be at least as small as JSON in bytes for a real view
      const jsonBytes = Buffer.byteLength(JSON.stringify(view), 'utf8');
      assert.ok(bin.length <= jsonBytes, `${id} binary (${bin.length}) <= json (${jsonBytes})`);
    }
  }
});

test('P2: binary intents round-trip for every action shape seen across games', () => {
  const intents = [
    { type: 'stand' },
    { type: 'play', uid: 12 },
    { type: 'play', uid: 3, color: 'blue' },
    { type: 'ask', rank: 5, target: 2 },
    { type: 'bid', value: 3 },
    { type: 'play', uids: [4, 5, 6] },
    { type: 'attack', actor: 7, target: { kind: 'player', id: 1 } },
    { type: 'act', action: { type: 'sg:sha', actor: 9000001, target: { kind: 'player', id: 2 } } },
  ];
  for (const m of intents) deepEqual(decodeIntent(encodeIntent(m)), m, JSON.stringify(m));
  assert.ok(Buffer.byteLength(JSON.stringify(intents[6])) > encodeIntent(intents[6]).length, 'binary intent is smaller');
});
