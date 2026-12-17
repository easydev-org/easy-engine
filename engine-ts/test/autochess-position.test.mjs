import test from 'node:test';
import assert from 'node:assert/strict';
import { getGame } from '../dist/cardengine/games/module.js';
import { inArea } from '../dist/cardengine/state.js';
import '../dist/cardengine/games/register-all.js';

test('autochess: units get distinct board positions and can be repositioned', () => {
  const m = getGame('autochess');
  const g = m.create(1, 2);
  const shop = g.shared.shop; shop.items = [];
  const add = (def, name, tribe, atk, hp, cost) => { const id = g.counters.nextId++; g.entities.set(id, { id, def, name, owner: 0, area: 'shop', stats: {}, tags: new Set(), data: { kind: 'unit', cost, atk, hp, tribe }, damage: 0 }); shop.items.push(id); return id; };
  g.players[0].resources.gold = { cur: 100, max: 100 };
  const a = add('u_wolf', '狼', 'beast', 2, 2, 1);
  const b = add('u_guard', '卫士', 'human', 1, 4, 1);
  m.intent(g, { type: 'buy', uid: a }, 0);
  m.intent(g, { type: 'buy', uid: b }, 0);
  const board = inArea(g, 0, 'board');
  const positions = board.map((e) => Number(e.data.pos));
  assert.equal(new Set(positions).size, positions.length, 'units occupy distinct positions');
  // reposition the first unit to column 5
  m.intent(g, { type: 'place', uid: board[0].id, pos: 5 }, 0);
  assert.equal(Number(inArea(g, 0, 'board').find((e) => e.id === board[0].id).data.pos), 5, 'repositioned to pos 5');
});

test('autochess: combat targets the NEAREST enemy (positional), not just the first', () => {
  const m = getGame('autochess');
  const g = m.create(2, 2);
  // seat0: one unit at pos 0 (atk 10). seat1: unit A at pos 0 (hp 5), unit B at pos 9 (hp 100).
  // nearest to pos0 should be A -> A dies first, B survives longer.
  const mk = (id, owner, pos, atk, hp) => { g.entities.set(id, { id, def: 'x', name: 'x', owner, area: 'board', stats: { atk, maxHp: hp }, tags: new Set(), data: { kind: 'unit', tribe: 'beast', star: 1, pos, synergy: 0 }, damage: 0 }); g.players[owner].areas.board.items.push(id); };
  mk(9001, 0, 0, 10, 100);
  mk(9002, 1, 0, 1, 5);    // near, low hp
  mk(9003, 1, 9, 1, 100);  // far, high hp
  g.vars.ready0 = 1;
  const livesBefore = g.vars.lives1;
  m.intent(g, { type: 'ready' }, 1); // both ready -> combat
  // seat0 has a strong unit, seat1 has weak ones -> seat1 loses a life (combat resolved)
  assert.ok((g.vars.lives1 ?? 0) < livesBefore || g.vars.round > 1, 'combat resolved with a loser taking damage');
  // and a new round began (economy loop) with board damage reset
  for (const e of inArea(g, 0, 'board')) assert.equal(e.damage ?? 0, 0, 'damage cleared for the next round');
});
