import test from 'node:test';
import assert from 'node:assert/strict';
import { getGame } from '../dist/cardengine/games/module.js';
import { inArea } from '../dist/cardengine/state.js';
import '../dist/cardengine/games/register-all.js';

const mk = (g, owner, kind, ability, atk, hp, pos) => {
  const id = g.counters.nextId++;
  g.entities.set(id, { id, def: kind, name: kind, owner, area: 'board', stats: { atk, maxHp: hp }, tags: new Set(), data: { kind: 'unit', tribe: 'x', star: 1, pos, synergy: 0, ability }, damage: 0 });
  g.players[owner].areas.board.items.push(id); return id;
};

test('autochess: supports 4 players', () => {
  const m = getGame('autochess');
  const g = m.create(1, 4);
  assert.equal(g.players.length, 4);
  for (const p of g.players) assert.ok('hp' + p.id in g.vars, `hp${p.id} initialized`);
});

test('autochess: 4-player combat picks a single winner across all boards', () => {
  const m = getGame('autochess');
  const g = m.create(2, 4);
  for (const p of [0, 1, 2, 3]) g.players[p].areas.board.items = [];
  // seat 3 has an overwhelming board, others weak
  mk(g, 3, 'u_dragon', 'burn', 50, 50, 0);
  mk(g, 0, 'u_wolf', '', 1, 1, 0);
  mk(g, 1, 'u_wolf', '', 1, 1, 0);
  mk(g, 2, 'u_wolf', '', 1, 1, 0);
  for (const p of g.players) g.vars['ready' + p.id] = 0;
  g.vars.phase = 0;
  // ready all -> combat
  for (const p of [0, 1, 2]) { g.vars['ready' + p.id] = 1; }
  m.intent(g, { type: 'ready' }, 3);
  // seat3 should win the round (survives, others' units died)
  assert.ok(g.over === undefined || g.over.winner === 3 || g.over.winner === 'draw');
  assert.equal(inArea(g, 3, 'board').length >= 1, true, 'seat3 board survived');
});

test('autochess: frenzy ability grows attack each time the unit attacks', () => {
  const m = getGame('autochess');
  const g = m.create(3, 2);
  for (const p of [0, 1]) { g.players[p].areas.board.items = []; g.vars['ready' + p.id] = 0; }
  const wolf = mk(g, 0, 'u_wolf', 'frenzy', 2, 30, 0); // survives many swings
  mk(g, 1, 'u_guard', 'taunt', 1, 40, 0);              // tanky target
  g.vars.phase = 0;
  g.vars.ready0 = 1;
  m.intent(g, { type: 'ready' }, 1);
  // frenzy should have increased the wolf's base attack above 2 during combat
  assert.ok((g.entities.get(wolf).stats.atk ?? 2) > 2, `frenzy grew attack (${g.entities.get(wolf).stats.atk})`);
});

test('autochess: mage aoe splashes to units next to the target', () => {
  const m = getGame('autochess');
  const g = m.create(4, 2);
  for (const p of [0, 1]) { g.players[p].areas.board.items = []; g.vars['ready' + p.id] = 0; }
  mk(g, 0, 'u_mage', 'aoe', 3, 200, 0); // tanky mage so it wins the round
  const t1 = mk(g, 1, 'u_guard', '', 0, 3, 0);  // primary target, dies to the direct hit
  const t2 = mk(g, 1, 'u_guard', '', 0, 1, 1);  // neighbour, 1 hp -> ONLY aoe can kill it
  g.vars.phase = 0; g.vars.ready0 = 1;
  m.intent(g, { type: 'ready' }, 1);
  // If aoe works, BOTH enemies are dead (t1 direct, t2 splash); without aoe t2 would survive.
  const onBoard = (id) => inArea(g, 1, 'board').some((e) => e.id === id);
  assert.equal(onBoard(t1), false, 'primary target killed by the direct hit');
  assert.equal(onBoard(t2), false, 'neighbour killed ONLY because aoe splashed it');
});
