import test from 'node:test';
import assert from 'node:assert/strict';
import { getGame } from '../dist/cardengine/games/module.js';
import '../dist/cardengine/games/register-all.js';

test('holdem: small/big blinds are posted from chips before the first action', () => {
  const m = getGame('holdem');
  const g = m.create(1, 3); // 3 seats, dealer 0 => SB=1, BB=2
  assert.equal(g.vars.pot, 15, 'pot = SB(5) + BB(10)');
  assert.equal(g.vars.bet1, 5, 'seat1 posted small blind');
  assert.equal(g.vars.bet2, 10, 'seat2 posted big blind');
  assert.equal(g.players[1].resources.chips.cur, 95, 'SB paid from chips');
  assert.equal(g.players[2].resources.chips.cur, 90, 'BB paid from chips');
  assert.equal(g.flow.actor, 0, 'UTG (after BB) acts first preflop');
  assert.equal(g.vars.currentBet, 10, 'current bet to match is the BB');
});

test('holdem: a full betting round completes when all match + act, advancing the street', () => {
  const m = getGame('holdem');
  const g = m.create(2, 3);
  // seat0 (UTG) calls, seat1 (SB) calls, seat2 (BB) checks -> flop
  m.intent(g, { type: 'call' }, 0);
  m.intent(g, { type: 'call' }, 1);
  m.intent(g, { type: 'call' }, 2);
  assert.equal(g.vars.street, 1, 'advanced to the flop after the round completed');
  assert.equal(g.shared.board.items.length, 3, 'flop = 3 community cards');
});
