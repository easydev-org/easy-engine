import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, area } from '../dist/cardengine/index.js';
import { entity, hero, resource } from '../dist/cardengine/state.js';
import { stat, resolveEffect, auraBonus } from '../dist/cardengine/index.js';

let seq = 950000;
function spawn(g, p, fields = {}) {
  const id = ++seq;
  const e = { id, name: fields.name ?? 'X', owner: p, area: fields.area ?? 'board', stats: { atk: 1, maxHp: 5, hp: 5, cost: 0, ...(fields.stats ?? {}) }, tags: new Set(fields.tags ?? []), data: { kind: fields.kind ?? 'minion', ...(fields.data ?? {}) }, damage: 0 };
  if (fields.auras) e.auras = fields.auras;
  g.entities.set(id, e); area(g, p, e.area).items.push(id); return e;
}

// ---------------------------------------------------------------- parallel resources (A)
test('resources are a keyed map: a game can run mana + energy + rage in parallel', () => {
  const g = createGame({ seed: 1 });
  const mana = resource(g, 0, 'mana');
  const energy = resource(g, 0, 'energy');
  const rage = resource(g, 0, 'rage');
  mana.cur = 3; mana.max = 3;
  energy.cur = 2; energy.max = 2;
  rage.cur = 5; rage.max = 10;
  // they are independent pools
  assert.equal(resource(g, 0, 'mana').cur, 3);
  assert.equal(resource(g, 0, 'energy').cur, 2);
  assert.equal(resource(g, 0, 'rage').cur, 5);
  // spending one does not touch the others
  resolveEffect(g, { kind: 'spendResource', player: 0, key: 'energy', n: 1 });
  assert.equal(resource(g, 0, 'energy').cur, 1);
  assert.equal(resource(g, 0, 'mana').cur, 3, 'mana untouched by an energy spend');
  assert.equal(resource(g, 0, 'rage').cur, 5);
});

test('gainResource raises max and refills; setResource sets cur/max directly', () => {
  const g = createGame({ seed: 1 });
  resolveEffect(g, { kind: 'gainResource', player: 0, key: 'energy', n: 2 });
  assert.equal(resource(g, 0, 'energy').cur, 2);
  assert.equal(resource(g, 0, 'energy').max, 2);
  resolveEffect(g, { kind: 'setResource', player: 0, key: 'rage', cur: 4, max: 8 });
  assert.equal(resource(g, 0, 'rage').cur, 4);
  assert.equal(resource(g, 0, 'rage').max, 8);
});

test('resources survive snapshot/restore with their keys', async () => {
  const { serialize, deserialize } = await import('../dist/cardengine/index.js');
  const g = createGame({ seed: 1 });
  resolveEffect(g, { kind: 'setResource', player: 0, key: 'rage', cur: 6, max: 9 });
  resolveEffect(g, { kind: 'setResource', player: 1, key: 'energy', cur: 1, max: 3 });
  const g2 = deserialize(serialize(g));
  assert.deepEqual(resource(g2, 0, 'rage'), { cur: 6, max: 9 });
  assert.deepEqual(resource(g2, 1, 'energy'), { cur: 1, max: 3 });
});

// ---------------------------------------------------------------- aura by predicate (B)
test('aura scope can be a PREDICATE (e.g. only targets with a tag, within a rule-defined group)', () => {
  const g = createGame({ seed: 1 });
  const tagged = spawn(g, 0, { stats: { atk: 2, hp: 2, maxHp: 2 }, tags: ['blessed'] });
  const plain = spawn(g, 0, { stats: { atk: 2, hp: 2, maxHp: 2 } });
  // a lord whose aura only buffs entities tagged 'blessed'
  spawn(g, 0, { auras: [{ stat: 'atk', amount: 3, scope: (_s, _src, t) => t.tags.has('blessed') }] });
  assert.equal(stat(g, tagged, 'atk'), 5, 'tagged minion gets +3');
  assert.equal(stat(g, plain, 'atk'), 2, 'untagged minion unaffected');
});

test('aura predicate can encode distance / ownership / any rule the game needs', () => {
  const g = createGame({ seed: 1 });
  // source at seat 0; a predicate: +1 atk to entities owned by seat 1 (the opponent)
  const mine = spawn(g, 0, { stats: { atk: 1, hp: 1, maxHp: 1 } });
  const theirs = spawn(g, 1, { stats: { atk: 1, hp: 1, maxHp: 1 } });
  spawn(g, 0, { auras: [{ stat: 'atk', amount: 1, scope: (_s, _src, t) => t.owner === 1 }] });
  assert.equal(stat(g, mine, 'atk'), 1);
  assert.equal(stat(g, theirs, 'atk'), 2);
});

test('string scopes still work (backward compatible) alongside predicates', () => {
  const g = createGame({ seed: 1 });
  const m = spawn(g, 0, { stats: { atk: 1, hp: 1, maxHp: 1 } });
  spawn(g, 0, { auras: [
    { stat: 'atk', amount: 1, scope: 'friendlyMinions' },
    { stat: 'atk', amount: 2, scope: (_s, _src, t) => t.data.kind === 'minion' },
  ] });
  assert.equal(stat(g, m, 'atk'), 4, 'shorthand + predicate auras stack');
  assert.equal(auraBonus(g, m, 'atk'), 3);
});
