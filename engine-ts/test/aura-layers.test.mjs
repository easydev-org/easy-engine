import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, area } from '../dist/cardengine/index.js';
import { entity } from '../dist/cardengine/state.js';
import { stat, applyAuras, auraBonus } from '../dist/cardengine/index.js';

let seq = 970000;
function spawn(g, p, fields = {}) {
  const id = ++seq;
  const e = { id, name: fields.name ?? 'X', owner: p, area: fields.area ?? 'board', stats: { atk: 1, maxHp: 5, hp: 5, cost: 0, ...(fields.stats ?? {}) }, tags: new Set(), data: { kind: 'minion' }, damage: 0 };
  if (fields.auras) e.auras = fields.auras;
  g.entities.set(id, e); area(g, p, e.area).items.push(id); return e;
}
const lord = (g, auras) => spawn(g, 0, { name: 'Lord', auras });

// ---------------------------------------------------------------- layering & order
test('layers order the operations: set(2) then add(0) is NOT the same as add then set', () => {
  // base atk 1. add +2 at layer 0, set-to-5 at layer 2 -> layer 0 first (1+2=3), then set 5 => 5
  const g = createGame({ seed: 1 });
  const t1 = spawn(g, 0, { stats: { atk: 1, hp: 1, maxHp: 1 } });
  lord(g, [
    { stat: 'atk', amount: 2, scope: 'friendlyMinions', layer: 0, op: 'add' },
    { stat: 'atk', amount: 5, scope: 'friendlyMinions', layer: 2, op: 'set' },
  ]);
  assert.equal(stat(g, t1, 'atk'), 5, 'add(0) applied before set(2) => 5');
});

test('reversing the layer numbers flips the result (order is data, deterministic)', () => {
  // set-to-5 at layer 0 first, then add +2 at layer 2 => 5+2 = 7
  const g = createGame({ seed: 1 });
  const t = spawn(g, 0, { stats: { atk: 1, hp: 1, maxHp: 1 } });
  lord(g, [
    { stat: 'atk', amount: 5, scope: 'friendlyMinions', layer: 0, op: 'set' },
    { stat: 'atk', amount: 2, scope: 'friendlyMinions', layer: 2, op: 'add' },
  ]);
  assert.equal(stat(g, t, 'atk'), 7, 'set(0) then add(2) => 7');
});

test('within a layer, `order` decides (lower first), independent of entity id', () => {
  const g = createGame({ seed: 1 });
  const t = spawn(g, 0, { stats: { atk: 1, hp: 1, maxHp: 1 } });
  // two sets in the same layer: the one with the HIGHER order wins (applied last)
  lord(g, [
    { stat: 'atk', amount: 9, scope: 'friendlyMinions', layer: 2, op: 'set', order: 0 },
    { stat: 'atk', amount: 4, scope: 'friendlyMinions', layer: 2, op: 'set', order: 5 },
  ]);
  assert.equal(stat(g, t, 'atk'), 4, 'same layer -> order 5 applied after order 0 => 4');
});

test('mul / min / max operators', () => {
  const g = createGame({ seed: 1 });
  const t = spawn(g, 0, { stats: { atk: 3, hp: 1, maxHp: 1 } });
  lord(g, [
    { stat: 'atk', amount: 2, scope: 'friendlyMinions', layer: 3, op: 'mul' }, // 3*2 = 6
    { stat: 'atk', amount: 8, scope: 'friendlyMinions', layer: 4, op: 'min' }, // min(6,8)=6
    { stat: 'atk', amount: 20, scope: 'friendlyMinions', layer: 4, op: 'max', order: 1 }, // max(6,20)=20
  ]);
  assert.equal(stat(g, t, 'atk'), 20);
});

test('determinism: shuffling aura insertion order yields the SAME result (sorted fold)', () => {
  const build = (order) => {
    const g = createGame({ seed: 1 });
    const t = spawn(g, 0, { stats: { atk: 1, hp: 1, maxHp: 1 } });
    const all = [
      { stat: 'atk', amount: 5, scope: 'friendlyMinions', layer: 2, op: 'set', order: 0 },
      { stat: 'atk', amount: 2, scope: 'friendlyMinions', layer: 0, op: 'add', order: 0 },
      { stat: 'atk', amount: 3, scope: 'friendlyMinions', layer: 0, op: 'add', order: 1 },
    ];
    lord(g, order ? all.slice().reverse() : all);
    return stat(g, t, 'atk');
  };
  // layer0 adds: 1+2+3 = 6, then layer2 set 5 => 5
  assert.equal(build(false), 5);
  assert.equal(build(true), 5, 'same result regardless of declaration order');
});

test('plain +N auras still behave like addition (backward compatible, layer 0 add)', () => {
  const g = createGame({ seed: 1 });
  const t = spawn(g, 0, { stats: { atk: 1, hp: 1, maxHp: 1 } });
  lord(g, [
    { stat: 'atk', amount: 1, scope: 'friendlyMinions' },
    { stat: 'atk', amount: 2, scope: 'friendlyMinions' },
  ]);
  assert.equal(stat(g, t, 'atk'), 4, '1 + (1+2)');
  assert.equal(auraBonus(g, t, 'atk'), 3, 'auraBonus still sums the add-ops');
});

test('applyAuras folds an explicit base (used by stat, testable directly)', () => {
  const g = createGame({ seed: 1 });
  const t = spawn(g, 0, { stats: { atk: 1, hp: 1, maxHp: 1 } });
  lord(g, [{ stat: 'atk', amount: 5, scope: 'friendlyMinions', layer: 2, op: 'set' }]);
  assert.equal(applyAuras(g, t, 'atk', 10), 5, 'set overrides any base');
});

test('removing a set-aura source drops it cleanly (pull-based, no mutation)', () => {
  const g = createGame({ seed: 1 });
  const t = spawn(g, 0, { stats: { atk: 1, hp: 1, maxHp: 1 } });
  const l = lord(g, [{ stat: 'atk', amount: 5, scope: 'friendlyMinions', layer: 2, op: 'set' }]);
  assert.equal(stat(g, t, 'atk'), 5);
  g.players[0].areas.board.items = g.players[0].areas.board.items.filter((x) => x !== l.id); l.area = 'graveyard';
  assert.equal(stat(g, t, 'atk'), 1, 'aura gone -> base value');
});
