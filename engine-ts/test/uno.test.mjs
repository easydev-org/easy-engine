import test from 'node:test';
import assert from 'node:assert/strict';
import { uno } from '../dist/cardengine/games/uno.js';
import { inArea, entity } from '../dist/cardengine/state.js';

test('uno: deals 7 to each seat, flips a table card', () => {
  const g = uno.create(1, 2);
  assert.equal(inArea(g, 0, 'hand').length, 7);
  assert.equal(inArea(g, 1, 'hand').length, 7);
  assert.equal(g.shared.pile.items.length, 1);
  const v = uno.view(g, 0);
  assert.equal(v.table.length, 1);
  assert.equal(v.you, 0);
});

test('uno: view masks other seats hands', () => {
  const g = uno.create(1, 3);
  const v = uno.view(g, 0);
  assert.ok(v.seats[0].hand.length === 7);
  assert.equal(v.seats[1].hand.length, 0);
  assert.equal(v.seats[2].hand.length, 0);
});

test('uno: only the actor may act; drawing passes the turn', () => {
  const g = uno.create(5, 2);
  const nonActor = g.flow.actor === 0 ? 1 : 0;
  assert.equal(uno.intent(g, { type: 'draw' }, nonActor), 'not your turn');
  const a = g.flow.actor;
  const before = inArea(g, a, 'hand').length;
  uno.intent(g, { type: 'draw' }, a);
  assert.equal(inArea(g, a, 'hand').length, before + 1, 'drew one');
  assert.notEqual(g.flow.actor, a, 'turn advanced');
});
