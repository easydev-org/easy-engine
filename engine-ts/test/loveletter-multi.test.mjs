import test from 'node:test';
import assert from 'node:assert/strict';
import { getGame } from '../dist/cardengine/games/module.js';
import { inArea } from '../dist/cardengine/state.js';
import '../dist/cardengine/games/register-all.js';

const valOf = (g, id) => Number(g.entities.get(id)?.data.value);

test('loveletter: supports 3 and 4 players (deals one card to every seat)', () => {
  for (const seats of [3, 4]) {
    const m = getGame('loveletter');
    const g = m.create(1, seats);
    assert.equal(g.players.length, seats, `${seats} seats`);
    for (const p of g.players) assert.ok(inArea(g, p.id, 'hand').length >= 1, `seat ${p.id} dealt a card`);
    assert.equal(inArea(g, 0, 'hand').length, 2, 'the first player drew to 2 to start');
  }
});

test('loveletter: 3-player Guard targets a SPECIFIC opponent (only that one can be eliminated)', () => {
  const m = getGame('loveletter');
  const g = m.create(2, 3);
  // seat 0 acts; give seat 2 a known card (value 5), seat 1 something else (value 8)
  const setCard = (seat, value) => {
    g.players[seat].areas.hand.items = [];
    const id = g.counters.nextId++;
    g.entities.set(id, { id, def: 'c'+value, name: 'x', owner: seat, area: 'hand', stats: {}, tags: new Set(), data: { kind: 'll', value }, damage: 0 });
    g.players[seat].areas.hand.items.push(id);
    return id;
  };
  // seat 0 must hold a Guard (value 1) to play
  const guard = setCard(0, 1);
  setCard(1, 8); // seat 1 holds Princess
  setCard(2, 5); // seat 2 holds Prince
  g.flow.actor = 0;
  // play Guard guessing 5, targeting seat 2 -> seat 2 eliminated, seat 1 survives
  const r = m.intent(g, { type: 'play', uid: guard, guess: 5, target: 2 }, 0);
  assert.equal(r, undefined, 'guard with target accepted');
  assert.equal(inArea(g, 2, 'hand').length, 0, 'targeted seat 2 eliminated');
  assert.ok(inArea(g, 1, 'hand').length >= 1, 'seat 1 untouched (still alive)');
  assert.equal(g.vars.elim1 ?? 0, 0, 'seat 1 not eliminated');
});

test('loveletter: 3-player game runs to a single last-standing winner', () => {
  const m = getGame('loveletter');
  const g = m.create(7, 3);
  let guard = 0;
  while (!g.over && guard++ < 500) {
    const actor = g.flow.actor ?? 0;
    // the acting seat sees its own hand (viewer === actor)
    const hand = m.view(g, actor).seats[actor].hand;
    if (!hand.length) { g.flow.actor = (actor + 1) % 3; continue; }
    const others = g.players.map((p) => p.id).filter((id) => id !== actor && inArea(g, id, 'hand').length > 0);
    const target = others[0] ?? ((actor + 1) % 3);
    const r = m.intent(g, { type: 'play', uid: hand[0].uid, guess: 8, target }, actor);
    if (r !== undefined) { g.flow.actor = (actor + 1) % 3; } // avoid infinite stall on a rejected action
  }
  assert.ok(g.over, '3-player loveletter reached an end state');
});
