import test from 'node:test';
import assert from 'node:assert/strict';
import { getGame } from '../dist/cardengine/games/module.js';
import '../dist/cardengine/games/register-all.js';

const box = (g) => g.box;

test('blackjack: surrender forfeits half the bet and ends the hand', () => {
  const m = getGame('blackjack');
  const g = m.create(1, 1);
  const b = box(g);
  const h = b.hands[b.active];
  const chips0 = g.players[h.seat].resources.chips.cur;
  g.flow.actor = h.seat;
  // remove insurance open by declining (dealer may show ace)
  if (b.insuranceOpen) m.intent(g, { type: 'decline-insurance' }, h.seat);
  const r = m.intent(g, { type: 'surrender' }, h.seat);
  assert.equal(r, undefined, 'surrender accepted on first two cards');
  // resolve the round (all hands done -> dealer + payout)
  // drive to phase 2
  let guard = 0; while (b.phase !== 2 && guard++ < 50) { const c = b.hands[b.active]; if (!c) break; m.intent(g, { type: 'stand' }, c.seat); }
  assert.equal(b.phase, 2, 'round finished');
  // surrender: bet 10 -> returns 5, net -5 from pre-bet stack
  assert.equal(g.players[h.seat].resources.chips.cur, chips0 + 5, 'half the bet returned');
});

test('blackjack: insurance is offered when the dealer shows an Ace and pays 2:1 on dealer blackjack', () => {
  const m = getGame('blackjack');
  const g = m.create(2, 1);
  const b = box(g);
  // force dealer up card to an Ace and hole card to a 10 (blackjack), open insurance
  const seat = b.hands[0].seat;
  if (b.dealer[0]) g.entities.delete(b.dealer[0]);
  if (b.dealer[1]) g.entities.delete(b.dealer[1]);
  const mk = (rank) => { const id = g.counters.nextId++; g.entities.set(id, { id, def: 'x', name: rank, owner: 0, area: 'dealt', stats: {}, tags: new Set(), data: { rank }, damage: 0 }); return id; };
  b.dealer = [mk('A'), mk('K')];
  b.insuranceOpen = true;
  g.flow.actor = seat;
  const chips0 = g.players[seat].resources.chips.cur;
  const ins = Math.floor(b.hands[0].bet / 2);
  assert.equal(m.intent(g, { type: 'insurance' }, seat), undefined, 'insurance taken');
  assert.equal(g.players[seat].resources.chips.cur, chips0 - ins, 'insurance stake deducted');
  // stand out; dealer has blackjack -> insurance pays 2:1 (stake returned + 2x)
  let guard = 0; while (b.phase !== 2 && guard++ < 50) { const c = b.hands[b.active]; if (!c) break; m.intent(g, { type: 'stand' }, c.seat); }
  assert.equal(b.phase, 2);
  // insurer: started chips0, paid ins, got back ins*3 (stake+2:1) then lost the main bet to dealer blackjack (0 payout)
  assert.equal(g.players[seat].resources.chips.cur, chips0 - ins + ins * 3, 'insurance paid 2:1 (stake returned + 2x)');
});
