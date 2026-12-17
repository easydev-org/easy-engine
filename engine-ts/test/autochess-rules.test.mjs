import test from 'node:test';
import assert from 'node:assert/strict';
import { getGame } from '../dist/cardengine/games/module.js';
import { inArea } from '../dist/cardengine/state.js';
import '../dist/cardengine/games/register-all.js';

test('autochess: buying 3 identical units merges into a 2-star unit', () => {
  const m = getGame('autochess');
  const g = m.create(1, 2);
  // rig the shop to three identical units
  const shop = g.shared.shop;
  shop.items = [];
  for (let i = 0; i < 3; i++) {
    const id = g.counters.nextId++;
    g.entities.set(id, { id, def: 'u_wolf', name: '狼', owner: 0, area: 'shop', stats: {}, tags: new Set(), data: { kind: 'unit', cost: 1, atk: 2, hp: 2, tribe: 'beast' }, damage: 0 });
    shop.items.push(id);
  }
  g.players[0].resources.gold = { cur: 100, max: 100 };
  const ids = shop.items.slice();
  for (const id of ids) m.intent(g, { type: 'buy', uid: id }, 0);
  const board = inArea(g, 0, 'board');
  assert.equal(board.length, 1, 'three wolves merged into one');
  assert.equal(Number(board[0].data.star), 2, 'merged unit is 2-star');
  assert.equal(board[0].stats.atk, 4, '2-star doubles attack');
});

test('autochess: 2+ of a tribe grants a synergy bonus', () => {
  const m = getGame('autochess');
  const g = m.create(2, 2);
  const shop = g.shared.shop; shop.items = [];
  const add = (def, name, tribe, atk, hp) => { const id = g.counters.nextId++; g.entities.set(id, { id, def, name, owner: 0, area: 'shop', stats: {}, tags: new Set(), data: { kind: 'unit', cost: 1, atk, hp, tribe }, damage: 0 }); shop.items.push(id); return id; };
  const a = add('u_guard', '卫士', 'human', 1, 4);
  const b = add('u_mage', '法师', 'human', 3, 2);
  g.players[0].resources.gold = { cur: 100, max: 100 };
  m.intent(g, { type: 'buy', uid: a }, 0);
  m.intent(g, { type: 'buy', uid: b }, 0);
  const board = inArea(g, 0, 'board');
  assert.ok(board.every((e) => Number(e.data.synergy) >= 1), 'both human units get synergy ≥1');
});
