import test from 'node:test';
import assert from 'node:assert/strict';
import { sanguosha as sg } from '../dist/cardengine/index.js';
import { entity, hero } from '../dist/cardengine/state.js';
import { stat, resolveEffect } from '../dist/cardengine/index.js';
import { perform, pass } from '../dist/cardengine/effects.js';

// Helpers: give a player a specific card in hand.
function give(g, p, kind) {
  const deck = g.players[p].areas.deck;
  // find a card of that kind anywhere in their deck
  const id = deck.items.find((i) => entity(g, i).data.kind === kind);
  if (id !== undefined) {
    resolveEffect(g, { kind: 'move', id, to: 'hand' });
    return entity(g, id);
  }
  // else manufacture one
  const nid = 7_500_000 + Math.floor(Math.random() * 100000);
  const e = { id: nid, def: kind, name: kind, owner: p, area: 'hand', stats: {}, tags: new Set(), data: { kind, suit: 'heart', rank: 7 }, damage: 0 };
  g.entities.set(nid, e); g.players[p].areas.hand.items.push(nid); return e;
}

test('setup: 4-player identity game with heroes, hands, distance, and the 濒死 field rule', () => {
  const g = sg.createSanguosha({ seed: 42 });
  assert.equal(g.players.length, 4);
  assert.equal(sg.seatCount(g), 4);
  // distance is circular
  assert.equal(sg.distance(g, 0, 1), 1);
  assert.equal(sg.distance(g, 0, 3), 1, 'seats 0 and 3 are adjacent around the table');
  assert.equal(sg.distance(g, 0, 2), 2);
  // heroes carry identity + player tag
  assert.equal(hero(g, 0).tags.has('player'), true);
  assert.equal(hero(g, 0).data.identity, 'lord');
  // the 濒死 rule exists as a FIELD effect (a shared in-play entity), not an engine flag
  assert.ok(g.shared.field.items.length >= 1);
  const rule = g.shared.field.items.map((i) => entity(g, i)).find((e) => e.name === '濒死规则');
  assert.ok(rule && rule.interceptors && rule.interceptors.length === 1, 'rescue is a field effect');
});

test('杀 -> response window: the target may play 闪 (dodges) or take 1 damage', () => {
  const g = sg.createSanguosha({ seed: 7 });
  const sha = give(g, 0, 'sha');
  const shan = give(g, 1, 'shan');
  const targetHpBefore = stat(g, hero(g, 1), 'hp');
  const res = perform(g, { type: 'sg:sha', actor: sha.id, player: 0, target: { kind: 'entity', id: hero(g, 1).id } });
  assert.equal(res.ok, true, '杀 played');
  assert.ok(g.prompt, 'a response window opened for the target');
  assert.equal(g.prompt.player, 1);
  assert.deepEqual(g.prompt.allow, ['sg:shan']);
  // target plays 闪 -> dodges, no damage
  const dodge = perform(g, { type: 'sg:shan', actor: shan.id, player: 1 });
  assert.equal(dodge.ok, true);
  assert.equal(stat(g, hero(g, 1), 'hp'), targetHpBefore, '闪 dodged the damage');
  assert.equal(g.prompt, undefined);
});

test('杀 -> target declines (pass): onPass deals the damage (放弃 is an action with consequences)', () => {
  const g = sg.createSanguosha({ seed: 9 });
  const sha = give(g, 0, 'sha');
  const before = stat(g, hero(g, 1), 'hp');
  perform(g, { type: 'sg:sha', actor: sha.id, player: 0, target: { kind: 'entity', id: hero(g, 1).id } });
  assert.equal(g.prompt.player, 1);
  const r = pass(g, 1);
  assert.equal(r.ok, true);
  assert.equal(stat(g, hero(g, 1), 'hp'), before - 1, 'declining 闪 cost 1 hp');
});

test('distance gates 杀: an out-of-range target cannot be attacked', () => {
  const g = sg.createSanguosha({ seed: 3, identities: ['lord', 'rebel', 'loyalist', 'rebel'] });
  // make seat 0 and seat 2 far apart: give seat 2 a huge range? no — base range 1, distance 2 -> out of range
  const sha = give(g, 0, 'sha');
  const res = perform(g, { type: 'sg:sha', actor: sha.id, player: 0, target: { kind: 'entity', id: hero(g, 2).id } });
  assert.equal(res.ok, false);
  assert.match(res.reason, /range/);
});

test('濒死求桃: a lethal player enters dying and gets rescued by 桃 (field-effect interceptor)', () => {
  const g = sg.createSanguosha({ seed: 5 });
  const hero2 = hero(g, 2);
  const tao = give(g, 2, 'tao');
  // deal lethal damage to seat 2's hero directly (simulating accumulated 杀)
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: hero2.id }, amount: 99 });
  assert.equal(entity(g, hero2.id).area, 'hero', 'NOT dead — dying (rescued by the field rule)');
  assert.ok(g.dying && g.dying.entity === hero2.id, 'marked dying');
  assert.ok(g.prompt, 'a save window is open');
  assert.equal(g.prompt.player, 2, 'the dying player is asked first (orderFrom self)');
  assert.deepEqual(g.prompt.allow, ['sg:tao']);
  // rescue with 桃
  const r = perform(g, { type: 'sg:tao', actor: tao.id, player: 2 });
  assert.equal(r.ok, true, '桃 rescued');
  assert.equal(g.dying, null);
  assert.equal(entity(g, hero2.id).area, 'hero', 'survived');
  assert.equal(stat(g, hero2, 'hp'), 1, 'back to 1 hp');
});

test('濒死 without rescue: everyone declines -> the player actually dies', () => {
  const g = sg.createSanguosha({ seed: 11 });
  const hero2 = hero(g, 2);
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: hero2.id }, amount: 99 });
  assert.ok(g.prompt);
  // decline through every seat in the rescue order
  let guard = 0;
  while (g.prompt && guard++ < 10) pass(g, g.prompt.player);
  assert.ok(entity(g, hero2.id).area === 'graveyard', 'unrescued hero died');
});

test('win condition: killing the lord ends the game (rebels win)', () => {
  const g = sg.createSanguosha({ seed: 13 });
  const lord = hero(g, 0);
  // kill the lord outright (bypass back-and-forth: everyone declines the save)
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: lord.id }, amount: 99 });
  let guard = 0;
  while (g.prompt && guard++ < 10) pass(g, g.prompt.player);
  assert.equal(entity(g, lord.id).area, 'graveyard');
  assert.ok(g.over, 'game is over');
  assert.notEqual(g.over.winner, 'draw', 'a rebel wins');
});

test('judgement (判定) reads suit/rank from card data', () => {
  const g = sg.createSanguosha({ seed: 17 });
  const topId = g.players[0].areas.deck.items[0];
  const top = entity(g, topId);
  const j = sg.sgJudge(g, 0);
  assert.equal(j.suit, String(top.data.suit), 'suit read from data');
  assert.equal(j.rank, Number(top.data.rank), 'rank read from data');
  assert.equal(entity(g, topId).area, 'graveyard', 'judged card revealed then discarded');
});
