import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, area } from '../dist/cardengine/index.js';
import { entity, hero } from '../dist/cardengine/state.js';
import { stat, statByRole, healthOf, resolveEffect } from '../dist/cardengine/index.js';

// Game A: hp/atk/mana  (the default). Game B: adds armor. Game C: adds magicAtk/resist/speed.
const STATS_A = [
  { id: 'atk', role: 'attack', default: 0 },
  { id: 'maxHp', kind: 'capacity', default: 1 },
  { id: 'hp', capOf: 'maxHp', role: 'health' },
  { id: 'cost', role: 'cost', default: 0 },
];
const STATS_B = [...STATS_A, { id: 'armor', default: 0 }];
const STATS_C = [
  { id: 'speed', default: 5 },
  { id: 'magicAtk', role: 'attack', default: 0 }, // this game's "attack" is magicAtk
  { id: 'resist', default: 0 },
  { id: 'maxHp', kind: 'capacity', default: 1 },
  { id: 'hp', capOf: 'maxHp', role: 'health' },
  { id: 'cost', role: 'cost', default: 0 },
];

let seq = 700000;
function spawn(g, p, stats) {
  const id = ++seq;
  const e = { id, name: 'X', owner: p, area: 'board', stats: { maxHp: 5, hp: 5, ...stats }, tags: new Set(), data: { kind: 'minion' }, damage: 0 };
  g.entities.set(id, e); area(g, p, 'board').items.push(id); return e;
}

test('game B: an armor stat exists and is a normal pluggable stat', () => {
  const g = createGame({ seed: 1, stats: STATS_B });
  assert.ok(g.statDefs.some((d) => d.id === 'armor'), 'armor declared');
  const m = spawn(g, 0, { armor: 3 });
  assert.equal(stat(g, m, 'armor'), 3, 'armor reads its value');
  // armor is NOT auto-applied to damage (that's a ruleset decision via replacements/triggers)
});

test('game C: magicAtk replaces atk as the attack role; resist/speed exist', () => {
  const g = createGame({ seed: 1, stats: STATS_C });
  assert.equal(statByRole(g, 'attack'), 'magicAtk', 'attack role maps to magicAtk in game C');
  assert.ok(g.statDefs.some((d) => d.id === 'resist'));
  assert.ok(g.statDefs.some((d) => d.id === 'speed'));
  const m = spawn(g, 0, { magicAtk: 7, resist: 2, speed: 9 });
  assert.equal(stat(g, m, 'magicAtk'), 7);
  assert.equal(stat(g, m, 'resist'), 2);
  assert.equal(stat(g, m, 'speed'), 9);
});

test('health role drives death even when the stat ids differ across games', () => {
  const g = createGame({ seed: 1, stats: STATS_C });
  const m = spawn(g, 0, { maxHp: 4, hp: 4 });
  assert.equal(healthOf(g, m), 4);
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: m.id }, amount: 4 });
  assert.equal(entity(g, m.id).area, 'graveyard', 'died via the health role (hp of maxHp)');
});

test('a game can declare a custom capacity stat (e.g. shield maxShield/shield) independent of hp', () => {
  const STATS_D = [...STATS_A,
    { id: 'maxShield', kind: 'capacity', default: 0 },
    { id: 'shield', capOf: 'maxShield' },
  ];
  const g = createGame({ seed: 1, stats: STATS_D });
  const m = spawn(g, 0, { maxHp: 3, hp: 3, maxShield: 5 });
  assert.equal(stat(g, m, 'shield'), 5, 'shield derives from maxShield');
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: m.id }, amount: 1 });
  assert.equal(stat(g, m, 'hp'), 2, 'hp 3->2');
  assert.equal(stat(g, m, 'shield'), 4, 'shield also 5->4 (shared damage counter, capOf)');
});

test('default stats still work unchanged (no regression)', () => {
  const g = createGame({ seed: 1 });
  assert.equal(statByRole(g, 'attack'), 'atk');
  assert.equal(statByRole(g, 'health'), 'hp');
  assert.equal(statByRole(g, 'cost'), 'cost');
  assert.equal(healthOf(g, hero(g, 0)), 30);
});
