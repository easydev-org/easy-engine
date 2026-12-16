import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, area, inArea } from '../dist/cardengine/index.js';
import { entity, hero, areaCount, isSharedArea, entityResource } from '../dist/cardengine/state.js';
import { stat, resolveEffect, register } from '../dist/cardengine/index.js';
import { perform } from '../dist/cardengine/effects.js';

let seq = 900000;
function spawn(g, p, fields = {}) {
  const id = ++seq;
  const e = { id, name: fields.name ?? 'X', owner: p, area: fields.area ?? 'board', stats: { atk: 1, maxHp: 5, hp: 5, cost: 0, ...(fields.stats ?? {}) }, tags: new Set(), data: { kind: fields.kind ?? 'minion', ...(fields.data ?? {}) }, damage: 0 };
  g.entities.set(id, e); area(g, p, e.area).items.push(id); return e;
}

// ------------------------------------------------------------------ shared/global areas
test('shared areas: one global instance, not one per player', () => {
  const g = createGame({ seed: 1 });
  assert.ok(isSharedArea(g, 'field'), 'field is declared shared');
  const f0 = spawn(g, 0, { area: 'field', kind: 'enchantment' });
  const f1 = spawn(g, 1, { area: 'field', kind: 'enchantment' });
  // both players' `area(g, p, 'field')` resolve to the SAME global bucket
  assert.equal(g.shared.field.items.length, 2, 'both cards in the one global field');
  assert.equal(area(g, 0, 'field'), area(g, 1, 'field'), 'field is shared between players');
  // while a per-player area like hand stays separate
  assert.notEqual(area(g, 0, 'hand'), area(g, 1, 'hand'));
});

test('a card can move from a player area into the shared field and back', () => {
  const g = createGame({ seed: 1 });
  // grab a card from player 0's hand
  const c = inArea(g, 0, 'hand')[0];
  resolveEffect(g, { kind: 'move', id: c.id, to: 'field' });
  assert.equal(entity(g, c.id).area, 'field');
  assert.equal(g.shared.field.items.includes(c.id), true, 'now in the shared field');
  assert.equal(inArea(g, 0, 'hand').includes(entity(g, c.id)), false, 'left the hand');
  // move it back to the player's board
  resolveEffect(g, { kind: 'move', id: c.id, to: 'board' });
  assert.equal(g.shared.field.items.includes(c.id), false);
  assert.equal(inArea(g, 0, 'board').includes(entity(g, c.id)), true);
});

test('shared area limits are respected (summon into a full shared zone is dropped)', () => {
  const g = createGame({ seed: 1 });
  g.shared.field.limit = 1;
  const a = spawn(g, 0, { area: 'field' });
  // summon tries to add a second -> over the limit -> dropped
  resolveEffect(g, { kind: 'summon', player: 0, def: 'wolf', area: 'field' });
  assert.equal(g.shared.field.items.length, 1, 'limit enforced on the shared zone');
  assert.equal(g.shared.field.items[0], a.id);
});

// ------------------------------------------------------------------ global counters
test('global counters: addVar/setVar with get semantics + varChange events', () => {
  const g = createGame({ seed: 1, vars: { storm: 2 } });
  assert.equal(g.vars.storm, 2, 'initial vars applied');
  const evs = resolveEffect(g, { kind: 'addVar', key: 'storm', amount: 3 });
  assert.equal(g.vars.storm, 5);
  assert.ok(evs.some((e) => e.type === 'varChange' && e.key === 'storm' && e.value === 5 && e.delta === 3));
  resolveEffect(g, { kind: 'setVar', key: 'storm', value: 0 });
  assert.equal(g.vars.storm, 0);
});

test('per-player counters live on the player, separate from global ones', () => {
  const g = createGame({ seed: 1 });
  resolveEffect(g, { kind: 'addVar', key: 'rage', amount: 4, player: 1 });
  assert.equal(g.players[1].vars.rage, 4);
  assert.equal(g.players[0].vars.rage, undefined, 'other player unaffected');
  assert.equal(g.vars.rage, undefined, 'not a global var');
});

test('triggers can react to a global counter change', () => {
  const g = createGame({ seed: 1 });
  const watcher = spawn(g, 0, { area: 'board' });
  const fired = [];
  watcher.triggers = [{ on: 'varChange', when: (_s, ev) => ev.key === 'storm', run: (_s, ev) => { fired.push(ev.value); return []; } }];
  resolveEffect(g, { kind: 'addVar', key: 'storm', amount: 1 });
  resolveEffect(g, { kind: 'addVar', key: 'storm', amount: 1 });
  assert.deepEqual(fired, [1, 2], 'trigger saw each new storm value');
});

// ------------------------------------------------------------------ damage source
test('damage events carry the source entity (for "when damaged by X" triggers)', () => {
  const g = createGame({ seed: 1 });
  const attacker = spawn(g, 0, { area: 'board', stats: { atk: 4 } });
  const victim = spawn(g, 1, { area: 'board' });
  { const r = entityResource(attacker, 'actions'); r.max = Math.max(r.max,1); r.cur = 1; }
  const seen = [];
  victim.triggers = [{ on: 'damage', when: (s, ev, self) => ev.target === self.id, run: (_s, ev) => { seen.push(ev.source); return []; } }];
  const res = perform(g, { type: 'attack', actor: attacker.id, player: 0, target: { kind: 'entity', id: victim.id } });
  assert.equal(res.ok, true);
  assert.equal(seen[0], attacker.id, 'victim saw the attacker as the damage source');
});

// ------------------------------------------------------------------ turn phases
test('turn phases: nextPhase cycles through the declared phase list', () => {
  const g = createGame({ seed: 1, phases: ['draw', 'play', 'discard', 'end'] });
  assert.equal(g.turn.phase, 'draw', 'turn starts on the first phase');
  const evs = resolveEffect(g, { kind: 'nextPhase' });
  assert.equal(g.turn.phase, 'play');
  assert.ok(evs.some((e) => e.type === 'phaseStart' && e.phase === 'play'));
  resolveEffect(g, { kind: 'nextPhase' });
  resolveEffect(g, { kind: 'nextPhase' });
  assert.equal(g.turn.phase, 'end');
  resolveEffect(g, { kind: 'nextPhase' });
  assert.equal(g.turn.phase, 'draw', 'cycles back to the first phase');
});

test('phase transitions fire phaseStart triggers', () => {
  const g = createGame({ seed: 1, phases: ['draw', 'play', 'end'] });
  const watcher = spawn(g, 0, { area: 'board' });
  const log = [];
  watcher.triggers = [{ on: 'phaseStart', run: (_s, ev) => { log.push(ev.phase); return []; } }];
  resolveEffect(g, { kind: 'nextPhase' });
  assert.deepEqual(log, ['play'], 'observed the new phase');
});
