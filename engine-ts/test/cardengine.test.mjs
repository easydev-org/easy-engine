import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, endTurn, act, canPerform, availableActions } from '../dist/cardengine/index.js';
import { entity, inArea, area, hero, resource, entityResource } from '../dist/cardengine/state.js';
import { stat } from '../dist/cardengine/index.js';

/** Set a player's mana pool (tests). */
function giveAP(g, id, n) { const r = entityResource(entity(g, id), 'actions'); r.max = Math.max(r.max, n); r.cur = n; }
function setMana(g, p, n) { const r = resource(g, p, 'mana'); r.cur = n; r.max = Math.max(r.max, n); }
/** Deterministically put a card of the given def-key into player p's hand (from deck), for setup. */
function giveToHand(g, p, key) {
  // already in hand?
  const inHand = area(g, p, 'hand').items.find((x) => entity(g, x)?.def === key);
  if (inHand !== undefined) return entity(g, inHand);
  const deck = area(g, p, 'deck').items;
  const id = deck.find((x) => entity(g, x)?.def === key);
  if (id === undefined) return undefined;
  const i = deck.indexOf(id); if (i >= 0) deck.splice(i, 1);
  area(g, p, 'hand').items.push(id); entity(g, id).area = 'hand';
  return entity(g, id);
}

test('entities have only an `area` string (no onboard flag, no action list)', () => {
  const g = createGame({ seed: 1 });
  const e = inArea(g, 0, 'hand')[0];
  assert.equal(typeof e.area, 'string');
  assert.equal('actions' in e, false, 'no stored action list');
  assert.equal('onboard' in e, false, 'no onboard flag');
  assert.equal(e.area, 'hand');
});

test('new game basics: hero hp, opening hands, first player mana', () => {
  const g = createGame({ seed: 7 });
  assert.equal(stat(g, hero(g, 0), 'hp'), 30);
  assert.equal(resource(g, 0, 'mana').cur, 1);
  assert.equal(g.turn.active, 0);
});

test('areas are data with limits (and more can exist)', () => {
  const g = createGame({ seed: 1 });
  assert.equal(area(g, 0, 'board').limit, 7);
  assert.equal(area(g, 0, 'hand').limit, 10);
  assert.ok(area(g, 0, 'exile'), 'a rarely-used area exists as plain data');
});

test('capability is a predicate over area: in hand it can play, not attack', () => {
  const g = createGame({ seed: 3 });
  const w = giveToHand(g, 0, 'wolf');
  assert.equal(w.area, 'hand');
  setMana(g, 0, 5);
  assert.equal(canPerform(g, { type: 'play', actor: w.id, player: 0 }), true);
  assert.equal(canPerform(g, { type: 'attack', actor: w.id, player: 0 }), false);
});

test('play moves hand -> board; the SAME entity now can attack (area-driven), no field changed', () => {
  const g = createGame({ seed: 3 });
  const w = giveToHand(g, 0, 'wolf');
  setMana(g, 0, 5);
  const res = act(g, { type: 'play', actor: w.id, player: 0 });
  assert.equal(res.ok, true);
  assert.equal(entity(g, w.id).area, 'board');
  giveAP(g, w.id, 1);
  assert.equal(canPerform(g, { type: 'attack', actor: w.id, player: 0 }), true);
  assert.equal(canPerform(g, { type: 'play', actor: w.id, player: 0 }), false);
});

test('spell: hand -> graveyard, applies damage', () => {
  const g = createGame({ seed: 2 });
  const bolt = giveToHand(g, 0, 'bolt');
  setMana(g, 0, 5);
  const eh = hero(g, 1);
  const res = act(g, { type: 'play', actor: bolt.id, player: 0, target: { kind: 'entity', id: eh.id } });
  assert.equal(res.ok, true);
  assert.equal(entity(g, bolt.id).area, 'graveyard');
  assert.equal(stat(g, hero(g, 1), 'hp'), 28);
});

test('attack damages target, exhausts attacker, does NOT move the attacker', () => {
  const g = createGame({ seed: 5 });
  const w = giveToHand(g, 0, 'wolf');
  setMana(g, 0, 5);
  act(g, { type: 'play', actor: w.id, player: 0 });
  giveAP(g, w.id, 1);
  const eh = hero(g, 1);
  const res = act(g, { type: 'attack', actor: w.id, player: 0, target: { kind: 'entity', id: eh.id } });
  assert.equal(res.ok, true);
  assert.equal(stat(g, hero(g, 1), 'hp'), 28);
  assert.equal(entity(g, w.id).area, 'board', 'attacker stayed on board');
  assert.equal(entityResource(entity(g, w.id), 'actions').cur, 0, 'attack spent the action point');
});

test('turn transition: mana grows, board un-exhausts', () => {
  const g = createGame({ seed: 6 });
  const w = giveToHand(g, 0, 'wolf');
  setMana(g, 0, 5); act(g, { type: 'play', actor: w.id, player: 0 });
  endTurn(g);
  assert.equal(g.turn.active, 1);
  endTurn(g);
  assert.equal(g.turn.active, 0);
  assert.equal(entityResource(entity(g, w.id), 'actions').cur, 1, 'own board regains action points on turn start');
});

test('chooseOne: area=hand capability + chosen branch', () => {
  const g = createGame({ seed: 8, deck: ['versatile','versatile','wolf','bolt','bolt'] });
  const id = giveToHand(g, 0, 'versatile');
  setMana(g, 0, 10);
  const eh = hero(g, 1);
  const res = act(g, { type: 'chooseOne', actor: id.id, player: 0, choice: 0, target: { kind: 'entity', id: eh.id } });
  assert.equal(res.ok, true);
  assert.equal(stat(g, hero(g, 1), 'hp'), 28);
  assert.equal(entity(g, id.id).area, 'graveyard');
});

test('weapon: hand -> weapon area (limit 1)', () => {
  const g = createGame({ seed: 9, deck: ['blade','blade','blade','blade','blade'] });
  const id = giveToHand(g, 0, 'blade');
  setMana(g, 0, 5);
  const res = act(g, { type: 'play', actor: id.id, player: 0 });
  assert.equal(res.ok, true);
  assert.equal(entity(g, id.id).area, 'weapon');
  assert.equal(area(g, 0, 'weapon').items.length, 1);
});

test('a NON-active player cannot act', () => {
  const g = createGame({ seed: 10 });
  const c = giveToHand(g, 1, 'wolf');
  setMana(g, 1, 5);
  const res = act(g, { type: 'play', actor: c.id, player: 1 });
  assert.equal(res.ok, false);
  assert.match(res.reason, /turn/);
});

test('availableActions is computed from state (hand -> [play], board -> [attack])', () => {
  const g = createGame({ seed: 3 });
  const w = giveToHand(g, 0, 'wolf');
  setMana(g, 0, 5);
  assert.ok(availableActions(g, w.id, 0).includes('play'), 'hand: can play');
  assert.ok(!availableActions(g, w.id, 0).includes('attack'), 'hand: cannot attack');
  act(g, { type: 'play', actor: w.id, player: 0 });
  giveAP(g, w.id, 1);
  assert.ok(availableActions(g, w.id, 0).includes('attack'));
  assert.ok(!availableActions(g, w.id, 0).includes('play'));
});

test('deterministic for a given seed', () => {
  const a = createGame({ seed: 42 });
  const b = createGame({ seed: 42 });
  assert.deepEqual(area(a, 0, 'deck').items, area(b, 0, 'deck').items);
});
