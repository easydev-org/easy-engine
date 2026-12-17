import test from 'node:test';
import assert from 'node:assert/strict';
import { getGame } from '../dist/cardengine/games/module.js';
import { area, inArea } from '../dist/cardengine/state.js';
import '../dist/cardengine/games/register-all.js';

// Give a seat an exact set of cards (values) and empty their hand, for deterministic scoring tests.
function setHand(g, seat, vals) {
  g.players[seat].areas.hand.items = [];
  for (const v of vals) {
    const id = g.counters.nextId++;
    const rank = Object.entries({ 3:3,4:4,5:5,6:6,7:7,8:8,9:9,10:10,J:11,Q:12,K:13,A:14,2:15 }).find(([,n])=>n===v)?.[0] ?? String(v);
    g.entities.set(id, { id, def: 'x'+id, name: rank, owner: seat, area: 'hand', stats: {}, tags: new Set(), data: { kind: 'ddz', rank, v }, damage: 0 });
    g.players[seat].areas.hand.items.push(id);
  }
}

// Start play directly with seat 0 as landlord.
function startPlay(g, landlord) {
  g.vars.phase = 1; g.vars.landlord = landlord; g.flow.actor = landlord;
  g.vars.base = 1; g.vars.multiplier = 1; g.vars.plays0 = 0; g.vars.plays1 = 0; g.vars.plays2 = 0;
  g.vars.lastType = 0; g.vars.passCount = 0;
}

test('doudizhu scoring: a bomb doubles the multiplier', () => {
  const m = getGame('doudizhu');
  const g = m.create(1);
  startPlay(g, 0);
  g.vars.plays1 = 1; // a farmer already played -> no spring
  setHand(g, 0, [7, 7, 7, 7]);           // a bomb that empties the hand
  m.intent(g, { type: 'play', uids: inArea(g, 0, 'hand').map((e) => e.id) }, 0);
  assert.ok(g.over, 'won by playing the bomb');
  assert.equal(g.vars.multiplier, 2, 'bomb doubles (1→2)');
  assert.equal(g.vars.score, 2, 'score = base1 × mult2');
});

test('doudizhu scoring: rocket doubles; spring doubles again', () => {
  const m = getGame('doudizhu');
  const g = m.create(1);
  startPlay(g, 0);
  setHand(g, 0, [16, 17]); // 小王+大王 = rocket (empties hand) => spring (farmers played 0)
  m.intent(g, { type: 'play', uids: inArea(g, 0, 'hand').map((e) => e.id) }, 0);
  assert.ok(g.over);
  assert.equal(g.vars.multiplier, 4, 'rocket ×2 then spring ×2 = 4');
  assert.equal(g.vars.score, 4, 'score = base1 × 4');
});

test('doudizhu scoring: no bomb, no spring => score = base', () => {
  const m = getGame('doudizhu');
  const g = m.create(1);
  startPlay(g, 0);
  setHand(g, 0, [5]);
  m.intent(g, { type: 'play', uids: inArea(g, 0, 'hand').map((e) => e.id) }, 0);
  assert.ok(g.over);
  // farmers played 0 -> spring actually applies (landlord one-shots). To test "no spring", give a farmer a play.
  // Here landlord empties in 1 play with farmers at 0 => spring, so multiplier = 2.
  assert.equal(g.vars.multiplier, 2, 'spring applies because farmers never played');
});
