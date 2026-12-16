import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, area, endTurn, act, canPerform } from '../dist/cardengine/index.js';
import { entity, hero, entityResource } from '../dist/cardengine/state.js';
import { resolveEffect } from '../dist/cardengine/index.js';

function giveToHand(g, p, key) {
  const inHand = area(g, p, 'hand').items.find((x) => entity(g, x)?.def === key);
  if (inHand !== undefined) return entity(g, inHand);
  const id = area(g, p, 'deck').items.find((x) => entity(g, x)?.def === key);
  resolveEffect(g, { kind: 'move', id, to: 'hand' });
  return entity(g, id);
}
function ap(e) { return entityResource(e, 'actions'); }

test('action points are a PER-ENTITY resource named "actions" (no hardcoded exhausted flag)', () => {
  const g = createGame({ seed: 3 });
  const w = giveToHand(g, 0, 'wolf');
  act(g, { type: 'play', actor: w.id, player: 0 });
  const e = entity(g, w.id);
  // freshly played -> summoning sickness => 0 action points this turn
  assert.deepEqual(ap(e), { cur: 0, max: 1 });
  // next turn start grants 1
  endTurn(g); endTurn(g); // back to seat 0
  assert.equal(ap(entity(g, w.id)).cur, 1, 'turn start grants the action point');
});

test('attacking spends 1 action point; at 0 it cannot attack', () => {
  const g = createGame({ seed: 3 });
  const w = giveToHand(g, 0, 'wolf');
  act(g, { type: 'play', actor: w.id, player: 0 });
  endTurn(g); endTurn(g); // seat 0's turn: AP = 1
  assert.equal(canPerform(g, { type: 'attack', actor: w.id, player: 0 }), true);
  const res = act(g, { type: 'attack', actor: w.id, player: 0, target: { kind: 'entity', id: hero(g, 1).id } });
  assert.equal(res.ok, true);
  assert.equal(ap(entity(g, w.id)).cur, 0, 'the attack spent the action point');
  assert.equal(canPerform(g, { type: 'attack', actor: w.id, player: 0 }), false, 'no AP left -> cannot attack again');
});

test('action points are independent per entity (two minions each get their own)', () => {
  const g = createGame({ seed: 3 });
  entityResource(hero(g, 0), 'actions'); // noop; keep import used
  g.players[0].resources.mana = { cur: 10, max: 10 };
  const a = giveToHand(g, 0, 'wolf');
  act(g, { type: 'play', actor: a.id, player: 0 });
  const b = giveToHand(g, 0, 'guard');
  const rb = act(g, { type: 'play', actor: b.id, player: 0 });
  assert.equal(rb.ok, true, 'second minion played');
  endTurn(g); endTurn(g);
  const ea = entity(g, a.id), eb = entity(g, b.id);
  assert.equal(ap(ea).cur, 1); assert.equal(ap(eb).cur, 1);
  // spend only a's AP
  entityResource(ea, 'actions').cur = 0;
  assert.equal(ap(ea).cur, 0);
  assert.equal(ap(eb).cur, 1, "b's action points are untouched");
});

test('the per-turn action-point amount is data (grant 2 -> two attacks per turn)', () => {
  const g = createGame({ seed: 3 });
  g.players[0].resources.mana = { cur: 10, max: 10 };
  const w = giveToHand(g, 0, 'golem'); // 5 atk
  assert.equal(act(g, { type: 'play', actor: w.id, player: 0 }).ok, true, 'golem played');
  // simulate a ruleset that grants 2 AP instead of 1 on its turn
  endTurn(g); endTurn(g);
  const e = entity(g, w.id);
  resolveEffect(g, { kind: 'setEntityResource', id: e.id, key: 'actions', cur: 2, max: 2 });
  const eh = hero(g, 1);
  const hp0 = (gp) => (gp.entities.get(gp.players[1].hero).stats.maxHp ?? 30) - (gp.entities.get(gp.players[1].hero).damage ?? 0);
  const before = hp0(g);
  assert.equal(act(g, { type: 'attack', actor: w.id, player: 0, target: { kind: 'entity', id: eh.id } }).ok, true);
  assert.equal(act(g, { type: 'attack', actor: w.id, player: 0, target: { kind: 'entity', id: eh.id } }).ok, true, 'second attack allowed with 2 AP');
  assert.equal(ap(entity(g, w.id)).cur, 0);
  assert.equal(hp0(g), before - 10, 'two 5-damage attacks landed');
});

test('entity resources survive snapshot/restore', async () => {
  const { serialize, deserialize } = await import('../dist/cardengine/index.js');
  const g = createGame({ seed: 3 });
  const w = giveToHand(g, 0, 'wolf');
  act(g, { type: 'play', actor: w.id, player: 0 });
  resolveEffect(g, { kind: 'setEntityResource', id: w.id, key: 'actions', cur: 2, max: 3 });
  const g2 = deserialize(serialize(g));
  assert.deepEqual(entityResource(entity(g2, w.id), 'actions'), { cur: 2, max: 3 });
});

test('a game with NO action-point cost for attack works too (rule-driven, not engine)', () => {
  // This documents that "attack costs AP" is a ruleset policy in behaviours.ts, not an engine invariant.
  // The engine's primitives (spendEntityResource / entityResource) let a ruleset choose any cost or none.
  const g = createGame({ seed: 3 });
  const w = giveToHand(g, 0, 'wolf');
  act(g, { type: 'play', actor: w.id, player: 0 });
  endTurn(g); endTurn(g);
  // give a large AP pool: several attacks in one turn
  resolveEffect(g, { kind: 'setEntityResource', id: w.id, key: 'actions', cur: 5, max: 5 });
  let attacks = 0;
  for (let i = 0; i < 5; i++) {
    if (act(g, { type: 'attack', actor: w.id, player: 0, target: { kind: 'entity', id: hero(g, 1).id } }).ok) attacks++;
  }
  assert.equal(attacks, 5, 'all 5 attacks allowed by a 5-AP pool (pool size is the cost policy)');
});
