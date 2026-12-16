import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, area } from '../dist/cardengine/index.js';
import { entity, hero } from '../dist/cardengine/state.js';
import { stat, resolveEffect, auraBonus } from '../dist/cardengine/index.js';

// Helpers: put a token entity directly on a board with chosen fields.
let seq = 500000;
function spawnBoard(g, p, fields = {}) {
  const id = ++seq;
  const e = {
    id, name: fields.name ?? 'X', owner: p, area: 'board',
    stats: { atk: 1, hp: 5, maxHp: 5, ...(fields.stats ?? {}) },
    tags: new Set(fields.tags ?? []),
    data: { kind: 'minion', ...(fields.data ?? {}) },
    damage: 0,
    ...(fields.auras ? { auras: fields.auras } : {}),
    ...(fields.triggers ? { triggers: fields.triggers } : {}),
    ...(fields.replacements ? { replacements: fields.replacements } : {}),
  };
  g.entities.set(id, e);
  area(g, p, 'board').items.push(id);
  return e;
}

test('AURA: +1/+1 to friendly minions is pulled (no mutation), and drops when the source leaves', () => {
  const g = createGame({ seed: 1 });
  const target = spawnBoard(g, 0, { stats: { atk: 2, hp: 2, maxHp: 2 } });
  const lord = spawnBoard(g, 0, { name: 'Lord', auras: [{ stat: 'atk', amount: 1, scope: 'friendlyMinions' }, { stat: 'maxHp', amount: 1, scope: 'friendlyMinions' }] });
  assert.equal(stat(g, target, 'atk'), 3, 'base 2 + aura 1');
  assert.equal(stat(g, target, 'hp'), 3, 'maxHp 2 + aura 1');
  // remove the lord from play -> aura gone, no double-application
  const items = area(g, 0, 'board').items; const i = items.indexOf(lord.id); items.splice(i, 1); lord.area = 'graveyard';
  assert.equal(stat(g, target, 'atk'), 2, 'aura removed cleanly');
  assert.equal(stat(g, target, 'hp'), 2);
});

test('AURA + damage: raising maxHp does not "heal" (damage is a counter)', () => {
  const g = createGame({ seed: 1 });
  const m = spawnBoard(g, 0, { stats: { hp: 5, maxHp: 5 } });
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: m.id }, amount: 2 }); // damage 2 -> hp 3
  assert.equal(stat(g, m, 'hp'), 3);
  spawnBoard(g, 0, { auras: [{ stat: 'maxHp', amount: 3, scope: 'friendlyMinions' }] });
  assert.equal(stat(g, m, 'hp'), 6, 'max 5+3 minus 2 damage'); // not fully healed to 8
});

test('AURA: enemyMinions scope only hits the opponent', () => {
  const g = createGame({ seed: 1 });
  const mine = spawnBoard(g, 0, { stats: { atk: 2, hp: 2, maxHp: 2 } });
  const theirs = spawnBoard(g, 1, { stats: { atk: 2, hp: 2, maxHp: 2 } });
  spawnBoard(g, 0, { auras: [{ stat: 'atk', amount: -1, scope: 'enemyMinions' }] });
  assert.equal(stat(g, mine, 'atk'), 2, 'my minion unaffected');
  assert.equal(stat(g, theirs, 'atk'), 1, 'enemy minion debuffed');
});

test('TRIGGER: "when a friendly minion is damaged, deal 1 to enemy hero" fires on damage', () => {
  const g = createGame({ seed: 1 });
  const watcher = spawnBoard(g, 0, {
    name: 'Watcher',
    triggers: [{
      on: 'damage',
      when: (_s, ev, self) => { const t = _s.entities.get(ev.target); return !!t && t.owner === self.owner && t.id !== self.id; },
      run: (_s, _ev, self) => [{ kind: 'damage', target: { kind: 'entity', id: hero(_s, self.owner === 0 ? 1 : 0).id }, amount: 1 }],
    }],
  });
  const ally = spawnBoard(g, 0, { stats: { hp: 5, maxHp: 5 } });
  const enemyHpBefore = stat(g, hero(g, 1), 'hp');
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: ally.id }, amount: 2, source: watcher.id });
  assert.equal(stat(g, ally, 'hp'), 3, 'ally took 2');
  assert.equal(stat(g, hero(g, 1), 'hp'), enemyHpBefore - 1, 'trigger dealt 1 to enemy hero');
});

test('TRIGGER insertion: damage on death chains resolve depth-first', () => {
  const g = createGame({ seed: 1 });
  // A dies -> on its death, deal 3 to B; B dies -> on B death, deal 1 to enemy hero.
  const enemyHeroId = hero(g, 1).id;
  const B = spawnBoard(g, 0, {
    name: 'B', stats: { hp: 2, maxHp: 2 },
    triggers: [{ on: 'death', when: (_s, ev, self) => ev.target === self.id, run: () => [{ kind: 'damage', target: { kind: 'entity', id: enemyHeroId }, amount: 1 }] }],
  });
  const A = spawnBoard(g, 0, {
    name: 'A', stats: { hp: 2, maxHp: 2 },
    triggers: [{ on: 'death', when: (_s, ev, self) => ev.target === self.id, run: () => [{ kind: 'damage', target: { kind: 'entity', id: B.id }, amount: 3 }] }],
  });
  const before = stat(g, hero(g, 1), 'hp');
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: A.id }, amount: 5 });
  assert.equal(entity(g, A.id).area, 'graveyard', 'A died');
  assert.equal(entity(g, B.id).area, 'graveyard', 'B died from A\'s death trigger (insertion)');
  assert.equal(stat(g, hero(g, 1), 'hp'), before - 1, 'B\'s death trigger dealt 1 to enemy hero');
});

test('REPLACEMENT: a damage shield rewrites lethal to 0 (fully prevented)', () => {
  const g = createGame({ seed: 1 });
  const m = spawnBoard(g, 0, {
    stats: { hp: 2, maxHp: 2 },
    replacements: [{ on: 'damage', when: (_s, ev, self) => ev.target === self.id && ev.amount >= 2, replace: () => 0 }],
  });
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: m.id }, amount: 5 });
  assert.equal(stat(g, m, 'hp'), 2, 'damage fully prevented');
  assert.equal(entity(g, m.id).area, 'board', 'still alive');
});

test('REPLACEMENT: rewrite damage to a fixed value', () => {
  const g = createGame({ seed: 1 });
  const m = spawnBoard(g, 0, {
    stats: { hp: 5, maxHp: 5 },
    replacements: [{ on: 'damage', when: (_s, ev, self) => ev.target === self.id, replace: (_s, ev) => Math.min(ev.amount, 1) }],
  });
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: m.id }, amount: 5 });
  assert.equal(stat(g, m, 'hp'), 4, 'capped at 1 damage');
});

test('lethal damage triggers death + SBA actually kills (hp<=0 -> graveyard)', () => {
  const g = createGame({ seed: 1 });
  const m = spawnBoard(g, 0, { stats: { hp: 2, maxHp: 2 } });
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: m.id }, amount: 2 });
  assert.equal(entity(g, m.id).area, 'graveyard');
});

test('auraBonus sums multiple sources deterministically', () => {
  const g = createGame({ seed: 1 });
  const t = spawnBoard(g, 0, { stats: { atk: 1, hp: 1, maxHp: 1 } });
  spawnBoard(g, 0, { auras: [{ stat: 'atk', amount: 1, scope: 'friendlyMinions' }] });
  spawnBoard(g, 0, { auras: [{ stat: 'atk', amount: 2, scope: 'friendlyMinions' }] });
  assert.equal(auraBonus(g, t, 'atk'), 3);
  assert.equal(stat(g, t, 'atk'), 4);
});
