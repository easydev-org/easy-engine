import test from 'node:test';
import assert from 'node:assert/strict';
import { getGame } from '../dist/cardengine/games/module.js';
import { inArea } from '../dist/cardengine/state.js';
import '../dist/cardengine/games/register-all.js';

// Helper: set up a decisive board for `winner` and ready both sides.
function playRound(g, m, winner) {
  // clear both boards, give winner a strong unit, loser a weak one
  for (const p of [0, 1]) { g.players[p].areas.board.items = []; }
  const mk = (id, owner, atk, hp) => { g.entities.set(id, { id, def: 'x', name: 'x', owner, area: 'board', stats: { atk, maxHp: hp }, tags: new Set(), data: { kind: 'unit', tribe: 'beast', star: 1, pos: 0, synergy: 0 }, damage: 0 }); g.players[owner].areas.board.items.push(id); };
  mk(90000, winner, 99, 99);
  mk(90001, 1 - winner, 1, 1);
  g.vars.ready0 = 1; g.vars.ready1 = 1;
  g.vars.phase = 0;
  // trigger combat via ready for seat 0 (both already flagged)
  m.intent(g, { type: 'ready' }, 0);
}

test('autochess: winner deals damage = surviving units to the loser HP pool', () => {
  const m = getGame('autochess');
  const g = m.create(1, 2);
  g.vars.hp0 = 10; g.vars.hp1 = 10; g.vars.streak0 = 0; g.vars.streak1 = 0;
  playRound(g, m, 0); // seat0 wins with 1 survivor
  assert.equal(g.vars.hp1, 9, 'loser HP dropped by 1 surviving unit');
  assert.equal(g.vars.hp0, 10, 'winner HP unchanged');
});

test('autochess: income = base 5 + interest(floor(gold/10), cap5) + streak bonus', () => {
  const m = getGame('autochess');
  const g = m.create(2, 2);
  g.vars.hp0 = 20; g.vars.hp1 = 20;
  g.players[0].resources.gold = { cur: 30, max: 99 }; // interest = 3
  g.players[1].resources.gold = { cur: 50, max: 99 }; // interest = 5 (cap)
  g.vars.streak0 = 2; // winner streak 2 -> +2 bonus
  g.vars.streak1 = 0;
  playRound(g, m, 0);
  // seat0 won so its streak becomes 3 -> at 3+, bonus = 3
  assert.equal(g.players[0].resources.gold.cur, 30 + 5 + 3 + 3, 'winner: base5 + interest3 + streak3');
  // seat1 lost, streak reset to 0 -> no streak bonus
  assert.equal(g.players[1].resources.gold.cur, 50 + 5 + 5 + 0, 'loser: base5 + interest5 + no streak');
});

test('autochess: a player at 0 HP is eliminated (game over)', () => {
  const m = getGame('autochess');
  const g = m.create(3, 2);
  g.vars.hp1 = 1; g.vars.hp0 = 20;
  playRound(g, m, 0);
  assert.ok(g.over, 'game ended when HP pool hit 0');
  assert.equal(g.over.winner, 0);
});
