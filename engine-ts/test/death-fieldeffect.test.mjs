import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, area } from '../dist/cardengine/index.js';
import { entity, hero } from '../dist/cardengine/state.js';
import { stat, resolveEffect } from '../dist/cardengine/index.js';

let seq = 920000;
function spawn(g, p, fields = {}) {
  const id = ++seq;
  const e = { id, name: fields.name ?? 'X', owner: p, area: fields.area ?? 'board', stats: { atk: 1, maxHp: 5, hp: 5, cost: 0, ...(fields.stats ?? {}) }, tags: new Set(fields.tags ?? []), data: { kind: fields.kind ?? 'minion', ...(fields.data ?? {}) }, damage: 0 };
  g.entities.set(id, e); area(g, p, e.area).items.push(id); return e;
}
function installField(g, interceptor) {
  const id = ++seq;
  const fe = { id, name: 'Field', owner: 0, area: 'field', stats: {}, tags: new Set(), data: { kind: 'field' }, damage: 0, interceptors: [interceptor] };
  g.entities.set(id, fe); g.shared.field.items.push(id); return fe;
}

// These tests show deaths are handled by FIELD EFFECTS (death interceptors), not engine flags.

test('field effect can make a tagged player IMMORTAL (heal instead of dying)', () => {
  const g = createGame({ seed: 1 });
  // a field effect: whenever someone with tag 'immortal' would die, heal them to full instead
  installField(g, {
    when: (_s, victim) => victim.tags.has('immortal'),
    intercept: (_s, victim) => [{ kind: 'heal', target: { kind: 'entity', id: victim.id }, amount: 999 }],
  });
  const m = spawn(g, 0, { stats: { hp: 3, maxHp: 3 }, tags: ['immortal'] });
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: m.id }, amount: 99 });
  assert.equal(entity(g, m.id).area, 'board', 'never left play — intercepted');
  assert.equal(stat(g, m, 'hp'), 3, 'healed back to full');
});

test('field effect only affects entities matching its predicate (tags drive it)', () => {
  const g = createGame({ seed: 1 });
  installField(g, {
    when: (_s, victim) => victim.tags.has('immortal'),
    intercept: (_s, victim) => [{ kind: 'heal', target: { kind: 'entity', id: victim.id }, amount: 999 }],
  });
  const protectedM = spawn(g, 0, { stats: { hp: 2, maxHp: 2 }, tags: ['immortal'] });
  const normalM = spawn(g, 0, { stats: { hp: 2, maxHp: 2 } });
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: protectedM.id }, amount: 2 });
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: normalM.id }, amount: 2 });
  assert.equal(entity(g, protectedM.id).area, 'board', 'tagged one survived');
  assert.equal(entity(g, normalM.id).area, 'graveyard', 'untagged one died normally');
});

test('removing the field effect restores normal death (pull-based, no lingering state)', () => {
  const g = createGame({ seed: 1 });
  const field = installField(g, {
    when: (_s, victim) => victim.tags.has('immortal'),
    intercept: (_s, victim) => [{ kind: 'heal', target: { kind: 'entity', id: victim.id }, amount: 999 }],
  });
  const m = spawn(g, 0, { stats: { hp: 2, maxHp: 2 }, tags: ['immortal'] });
  // remove the field from play
  g.shared.field.items = g.shared.field.items.filter((x) => x !== field.id); field.area = 'graveyard';
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: m.id }, amount: 2 });
  assert.equal(entity(g, m.id).area, 'graveyard', 'no protector -> dies');
});
