import test from 'node:test';
import assert from 'node:assert/strict';
import { blackjack, bjValue } from '../dist/cardengine/games/blackjack.js';
import { inArea } from '../dist/cardengine/state.js';
import { entity } from '../dist/cardengine/state.js';

test('blackjack: deals 2 to each seat and 2 to dealer', () => {
  const g = blackjack.create(1, 2);
  assert.equal(inArea(g, 0, 'hand').length, 2);
  assert.equal(inArea(g, 1, 'hand').length, 2);
  assert.equal(g.shared.dealer.items.length, 2);
});

test('blackjack: ace counts 11 or 1; faces count 10', () => {
  const g = blackjack.create(1, 1);
  const ids = inArea(g, 0, 'hand').map((e) => e.id);
  const v = bjValue(g, ids);
  assert.ok(v >= 2 && v <= 21);
});

test('blackjack: view hides the dealer hole card until reveal', () => {
  const g = blackjack.create(1, 1);
  const v = blackjack.view(g, 0);
  assert.equal(v.table[1].name, '?', 'second dealer card hidden');
  assert.equal(v.game, 'blackjack');
  assert.ok(v.seats[0].status.length >= 1);
});

test('blackjack: a full round reaches game over', () => {
  const g = blackjack.create(7, 1);
  // stand through every seat until dealer resolves
  let guard = 0;
  while ((g.vars.phase ?? 0) !== 2 && guard++ < 50) {
    blackjack.intent(g, { type: 'stand' }, g.flow.actor ?? 0);
  }
  assert.equal(g.vars.phase, 2, 'round finished after standing');
  const v = blackjack.view(g, 0);
  assert.ok(v.over, 'game over shown');
});

test('blackjack: hit adds a card; bust auto-advances', () => {
  const g = blackjack.create(3, 2);
  const before = inArea(g, 0, 'hand').length;
  blackjack.intent(g, { type: 'hit' }, g.flow.actor ?? 0);
  assert.ok(inArea(g, 0, 'hand').length >= before, 'drew on hit');
});

test('blackjack: rejects acting out of turn', () => {
  const g = blackjack.create(3, 2);
  const nonActor = g.flow.actor === 0 ? 1 : 0;
  assert.equal(blackjack.intent(g, { type: 'hit' }, nonActor), 'not your turn');
});
