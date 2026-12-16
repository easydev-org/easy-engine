import test from 'node:test';
import assert from 'node:assert/strict';
import { sanguosha as sg } from '../dist/cardengine/index.js';
import { entity, hero } from '../dist/cardengine/state.js';
import { stat, resolveEffect } from '../dist/cardengine/index.js';
import { perform, pass } from '../dist/cardengine/effects.js';

function equipDirect(g, p, kind) {
  const e = give(g, p, kind);
  resolveEffect(g, { kind: 'move', id: e.id, to: 'equip' });
  return e;
}

function give(g, p, kind) {
  const nid = 7_600_000 + Math.floor(Math.random() * 1e6);
  const def = sg.SG_CARDS[kind] ?? { name: kind, kind, data: {} };
  const e = { id: nid, def: kind, name: def.name, owner: p, area: 'hand', stats: {}, tags: new Set(), data: { kind: def.kind, ...(def.data ?? {}), suit: 'heart', rank: 7 }, damage: 0 };
  g.entities.set(nid, e); g.players[p].areas.hand.items.push(nid); return e;
}

test('equipment: a weapon in the equip area raises attack range (data-driven)', () => {
  const g = sg.createSanguosha({ seed: 1, identities: ['lord', 'rebel', 'loyalist', 'rebel'] });
  assert.equal(sg.attackRange(g, 0), 1, 'base range 1');
  const sword = give(g, 0, 'sword'); // range +1
  perform(g, { type: 'sg:equip', actor: sword.id, player: 0 });
  assert.equal(entity(g, sword.id).area, 'equip');
  assert.equal(sg.attackRange(g, 0), 2, 'sword gives +1 range');
  // distance 2 (seat 2) is now within range 2
  assert.equal(sg.inRange(g, 0, 2), true);
});

test('equipment: a defensive horse raises the distance OTHERS must cover', () => {
  const g = sg.createSanguosha({ seed: 1, identities: ['lord', 'rebel', 'loyalist', 'rebel'] });
  assert.equal(sg.effDistance(g, 0, 1), 1, 'adjacent');
  equipDirect(g, 1, 'horseDef'); // +1 defensive horse
  assert.equal(sg.effDistance(g, 0, 1), 2, 'now distance 2 from seat 0');
  // seat 0 with base range 1 can no longer reach seat 1
  assert.equal(sg.inRange(g, 0, 1), false);
});

test('equipment: putting a new weapon in the same slot discards the old one', () => {
  const g = sg.createSanguosha({ seed: 1 });
  const sword = give(g, 0, 'sword');
  const crossbow = give(g, 0, 'crossbow');
  perform(g, { type: 'sg:equip', actor: sword.id, player: 0 });
  perform(g, { type: 'sg:equip', actor: crossbow.id, player: 0 });
  assert.equal(entity(g, crossbow.id).area, 'equip');
  assert.equal(entity(g, sword.id).area, 'graveyard', 'old weapon discarded');
  assert.equal(sg.equipIn(g, 0, 'weapon').id, crossbow.id);
});

test('诸葛连弩 allows multiple 杀 in one turn (no exhaustion)', () => {
  const g = sg.createSanguosha({ seed: 1 });
  const crossbow = give(g, 0, 'crossbow');
  perform(g, { type: 'sg:equip', actor: crossbow.id, player: 0 });
  const shan1 = give(g, 1, 'shan'); const shan2 = give(g, 1, 'shan');
  const sha1 = give(g, 0, 'sha'); const sha2 = give(g, 0, 'sha');
  const r1 = perform(g, { type: 'sg:sha', actor: sha1.id, player: 0, target: { kind: 'entity', id: hero(g, 1).id } });
  assert.equal(r1.ok, true);
  perform(g, { type: 'sg:shan', actor: shan1.id, player: 1 });
  // second 杀 is still allowed because crossbow grants unlimitedSha
  const r2 = perform(g, { type: 'sg:sha', actor: sha2.id, player: 0, target: { kind: 'entity', id: hero(g, 1).id } });
  assert.equal(r2.ok, true, 'second 杀 allowed with 诸葛连弩');
  perform(g, { type: 'sg:shan', actor: shan2.id, player: 1 });
});

test('决斗: alternating 杀 chain — the one who fails to play 杀 takes 1 damage', () => {
  const g = sg.createSanguosha({ seed: 1 });
  const duel = give(g, 0, 'duel');
  const sha1 = give(g, 1, 'sha');   // defender answers with 杀 -> bounces back
  // player 0 initiates 决斗 on player 1
  const r = perform(g, { type: 'sg:duel', actor: duel.id, player: 0, target: { kind: 'entity', id: hero(g, 1).id } });
  assert.equal(r.ok, true);
  assert.equal(g.prompt.player, 1, 'defender must respond first');
  const before = stat(g, hero(g, 0), 'hp');
  // defender plays 杀 -> demand bounces to player 0, who has none -> pass -> player 0 takes damage
  perform(g, { type: 'sg:duelSha', actor: sha1.id, player: 1 });
  assert.equal(g.prompt.player, 0, 'initiator must now respond');
  pass(g, 0);
  assert.equal(stat(g, hero(g, 0), 'hp'), before - 1, 'the one who failed to play 杀 took 1');
});

test('决斗: defender who declines immediately takes the damage', () => {
  const g = sg.createSanguosha({ seed: 1 });
  const duel = give(g, 0, 'duel');
  const before = stat(g, hero(g, 1), 'hp');
  perform(g, { type: 'sg:duel', actor: duel.id, player: 0, target: { kind: 'entity', id: hero(g, 1).id } });
  assert.equal(g.prompt.player, 1);
  pass(g, 1);
  assert.equal(stat(g, hero(g, 1), 'hp'), before - 1);
});

test('distance model is data-driven: sword range interacts with defensive horse', () => {
  const g = sg.createSanguosha({ seed: 1, identities: ['lord', 'rebel', 'loyalist', 'rebel'] });
  // seat 0 -> seat 2 distance is 2. Give seat 0 sword (range 2) and seat 2 a horse (dist 3).
  const sword = give(g, 0, 'sword');
  perform(g, { type: 'sg:equip', actor: sword.id, player: 0 });
  assert.equal(sg.inRange(g, 0, 2), true, 'range 2 reaches distance 2');
  equipDirect(g, 2, 'horseDef');
  assert.equal(sg.inRange(g, 0, 2), false, 'horse pushes to distance 3 > range 2');
});
