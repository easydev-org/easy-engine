import test from 'node:test';
import assert from 'node:assert/strict';
import { blackjack, bjValue } from '../dist/cardengine/games/blackjack.js';

// Reach into the module's box via the game state (g.box is the serialized hand box).
const box = (g) => g.box;

test('blackjack: each seat antes a hand of 2 and the dealer has 2', () => {
  const g = blackjack.create(1, 2);
  const b = box(g);
  assert.equal(b.hands.length, 2, 'two seats = two hands');
  assert.ok(b.hands.every((h) => h.cards.length === 2), 'each hand dealt 2');
  assert.equal(b.dealer.length, 2, 'dealer has 2 (one hidden)');
  assert.ok(b.hands.every((h) => h.bet === 10), 'base bet 10 each');
});

test('blackjack: value counts ace 11/1 and faces 10', () => {
  const g = blackjack.create(1, 1);
  // synthetic value checks
  const mk = (rank) => { const id = g.counters.nextId++; g.entities.set(id, { id, def: 'x', name: rank, owner: 0, area: 'dealt', stats: {}, tags: new Set(), data: { rank }, damage: 0 }); return id; };
  assert.equal(bjValue(g, [mk('A'), mk('K')]), 21);
  assert.equal(bjValue(g, [mk('A'), mk('A'), mk('9')]), 21); // 11+1+9
  assert.equal(bjValue(g, [mk('K'), mk('Q'), mk('J')]), 30);
});

test('blackjack: double down doubles the bet and draws exactly one card then stands', () => {
  const g = blackjack.create(3, 1);
  const b = box(g);
  const seat = b.hands[b.active].seat;
  const chips0 = g.players[seat].resources.chips.cur;
  const bet0 = b.hands[b.active].bet;
  const r = blackjack.intent(g, { type: 'double' }, seat);
  assert.equal(r, undefined, 'double accepted');
  const h = b.hands.find((x) => x.seat === seat && x.doubled);
  assert.ok(h, 'a doubled hand exists');
  assert.equal(h.bet, bet0 * 2, 'bet doubled');
  assert.equal(g.players[seat].resources.chips.cur, chips0 - bet0, 'paid one extra bet');
  assert.equal(h.cards.length, 3, 'drew exactly one extra card');
  assert.equal(h.done, true, 'doubling stands the hand');
});

test('blackjack: split turns a pair into two hands each with a bet', () => {
  const g = blackjack.create(5, 1);
  const b = box(g);
  // rig a pair: set the active hand to two equal-rank cards
  const seats = g.players.map((p) => p.id);
  const h = b.hands[b.active];
  // rebuild its cards as a pair of 8s
  const mk = (rank) => { const id = g.counters.nextId++; g.entities.set(id, { id, def: 'x', name: rank, owner: h.seat, area: 'dealt', stats: {}, tags: new Set(), data: { rank }, damage: 0 }); return id; };
  h.cards = [mk('8'), mk('8')];
  g.players[h.seat].resources.chips.cur = 100;
  const handsBefore = b.hands.length;
  g.flow.actor = h.seat;
  const r = blackjack.intent(g, { type: 'split' }, h.seat);
  assert.equal(r, undefined, 'split accepted');
  assert.equal(b.hands.length, handsBefore + 1, 'one extra hand created');
  const seatHands = b.hands.filter((x) => x.seat === h.seat);
  assert.equal(seatHands.length, 2, 'the seat now has two hands');
  assert.ok(seatHands.every((x) => x.bet === 10), 'both hands carry a bet');
});

test('blackjack: a full round resolves and pays out (chips conserved sensibly)', () => {
  const g = blackjack.create(7, 2);
  const b = box(g);
  let guard = 0;
  while (b.phase !== 2 && guard++ < 200) {
    const cur = b.hands[b.active];
    if (!cur) break;
    blackjack.intent(g, { type: 'stand' }, cur.seat);
  }
  assert.equal(b.phase, 2, 'round finished');
  assert.ok(g.over, 'game over set');
  // every bust/push/win leaves chips ≥ 0
  for (const p of g.players) assert.ok(p.resources.chips.cur >= 0);
});

test('blackjack: rejects acting out of turn', () => {
  const g = blackjack.create(3, 2);
  const b = box(g);
  const nonActor = b.hands[b.active].seat === 0 ? 1 : 0;
  assert.equal(blackjack.intent(g, { type: 'hit' }, nonActor), 'not your turn');
});
