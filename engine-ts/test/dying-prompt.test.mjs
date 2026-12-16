import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, area } from '../dist/cardengine/index.js';
import { entity, hero } from '../dist/cardengine/state.js';
import { stat, resolveEffect, closePrompt, isPromptOpen } from '../dist/cardengine/index.js';
import { perform, pass } from '../dist/cardengine/effects.js';

let seq = 910000;
function spawn(g, p, fields = {}) {
  const id = ++seq;
  const e = { id, name: fields.name ?? 'X', owner: p, area: fields.area ?? 'board', stats: { atk: 1, maxHp: 5, hp: 5, cost: 0, ...(fields.stats ?? {}) }, tags: new Set(fields.tags ?? []), data: { kind: fields.kind ?? 'minion', ...(fields.data ?? {}) }, damage: 0 };
  g.entities.set(id, e); area(g, p, e.area).items.push(id); return e;
}

// A field effect that rescues: a shared entity whose death interceptor turns a lethal *player* into a
// dying state with a seat-ordered rescue prompt. This is RULESET DATA living in the shared 'field' area,
// not an engine flag.
function installRescueField(g, order) {
  const id = ++seq;
  const fe = { id, name: 'RescueField', owner: 0, area: 'field', stats: {}, tags: new Set(), data: { kind: 'field' }, damage: 0,
    interceptors: [{
      when: (_s, victim) => victim.tags.has('player'),
      intercept: (_s, victim) => [{ kind: 'enterDying', entity: victim.id, order, allow: ['rescue'] }],
    }] };
  g.entities.set(id, fe); g.shared.field.items.push(id); return fe;
}

// ---------------------------------------------------------------- dying / rescue (三国杀 濒死求桃)
test('field-effect rescue: a lethal player entity enters DYING (not dead) and seats are asked in order', () => {
  const g = createGame({ seed: 1, seatOrder: [1, 0] });
  installRescueField(g, [1, 0]);
  const m = spawn(g, 0, { stats: { hp: 2, maxHp: 2 }, tags: ['player'] });
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: m.id }, amount: 2 });
  assert.equal(entity(g, m.id).area, 'board', 'NOT dead yet — dying');
  assert.ok(g.dying && g.dying.entity === m.id, 'marked dying');
  assert.ok(isPromptOpen(g), 'a rescue window opened');
  assert.equal(g.prompt.player, 1, 'first seat in seatOrder is asked first');
  assert.deepEqual(g.prompt.allow, ['rescue']);
});

test('field-effect rescue: a player rescues the dying entity -> it survives, remaining asks are skipped', () => {
  const g = createGame({ seed: 1, seatOrder: [1, 0] });
  installRescueField(g, [1, 0]);
  const m = spawn(g, 0, { stats: { hp: 2, maxHp: 2 }, tags: ['player'] });
  const peach = spawn(g, 1, { area: 'hand', kind: 'spell' }); // the 桃
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: m.id }, amount: 2 });
  assert.equal(g.prompt.player, 1, 'player 1 asked');
  const res = perform(g, { type: 'rescue', actor: peach.id, player: 1, target: { kind: 'entity', id: m.id } });
  assert.equal(res.ok, true, 'rescue accepted out of turn');
  assert.equal(g.dying, null, 'no longer dying');
  assert.equal(entity(g, m.id).area, 'board', 'saved — still on board');
  assert.equal(stat(g, m, 'hp'), 1, 'hp restored to 1');
  assert.equal(g.prompt, undefined, 'window chain ended (survivor needs no further asks)');
  assert.equal(entity(g, peach.id).area, 'graveyard', 'the 桃 was consumed');
});

test('field-effect rescue: everyone declines -> the entity actually dies', () => {
  const g = createGame({ seed: 1, seatOrder: [1, 0] });
  installRescueField(g, [1, 0]);
  const m = spawn(g, 0, { stats: { hp: 1, maxHp: 1 }, tags: ['player'] });
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: m.id }, amount: 1 });
  assert.equal(g.prompt.player, 1);
  assert.equal(pass(g, 1).ok, true, 'seat 1 declines');
  assert.equal(g.prompt.player, 0, 'next seat asked');
  assert.equal(pass(g, 0).ok, true, 'seat 0 declines');
  assert.equal(entity(g, m.id).area, 'graveyard', 'unrescued -> died');
  assert.equal(g.dying, null);
});

test('field-effect rescue: multi-player chain — a later seat can still rescue', () => {
  const g = createGame({ seed: 1, seatOrder: [1, 0] });
  installRescueField(g, [1, 0]);
  const m = spawn(g, 1, { stats: { hp: 1, maxHp: 1 }, tags: ['player'] });
  const peach = spawn(g, 0, { area: 'hand', kind: 'spell' });
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: m.id }, amount: 1 });
  assert.equal(g.prompt.player, 1);
  pass(g, 1); // seat 1 declines
  assert.equal(g.prompt.player, 0, 'now seat 0');
  const res = perform(g, { type: 'rescue', actor: peach.id, player: 0, target: { kind: 'entity', id: m.id } });
  assert.equal(res.ok, true);
  assert.equal(entity(g, m.id).area, 'board', 'saved by the later seat');
});

test('non-player entities (no matching interceptor) still die immediately', () => {
  const g = createGame({ seed: 1 });
  installRescueField(g, [1, 0]); // field is present but only intercepts tag 'player'
  const m = spawn(g, 0, { stats: { hp: 2, maxHp: 2 } }); // no 'player' tag
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: m.id }, amount: 2 });
  assert.equal(entity(g, m.id).area, 'graveyard');
  assert.equal(g.dying, null);
  assert.equal(isPromptOpen(g), false, 'no rescue window');
});

// ---------------------------------------------------------------- re-entrant / multi-player prompt chain
test('queuePrompt: opens a chain of windows in order, each closed by pass', () => {
  const g = createGame({ seed: 1 });
  resolveEffect(g, { kind: 'openPrompt', player: 1, reason: 'ask 1', allow: ['play'] });
  resolveEffect(g, { kind: 'queuePrompt', player: 0, reason: 'ask 0', allow: ['play'] });
  assert.equal(g.prompt.player, 1);
  pass(g, 1);
  assert.equal(g.prompt.player, 0, 'second window opened after the first closed');
  pass(g, 0);
  assert.equal(g.prompt, undefined, 'chain exhausted');
});

test('counter-the-counter: a response can itself open a new window (re-entrant)', async () => {
  const { register } = await import('../dist/cardengine/effects.js');
  // a behaviour whose effect opens ANOTHER window for the opponent (a counter)
  register('chain', {
    can: (_s, actor) => actor.area === 'hand' ? true : 'not in hand',
    run: (state, actor, action) => ({ ok: true, effects: [
      { kind: 'move', id: actor.id, to: 'graveyard' },
      { kind: 'openPrompt', player: action.player === 0 ? 1 : 0, reason: 'counter?', allow: ['chain'] },
    ] }),
  });
  const g = createGame({ seed: 1 });
  const c0 = spawn(g, 0, { area: 'hand' });
  const c1 = spawn(g, 1, { area: 'hand' });
  // player 0 (active) plays -> opens a window for player 1 (the first counter)
  resolveEffect(g, { kind: 'openPrompt', player: 1, reason: 'counter?', allow: ['chain'] });
  assert.equal(g.prompt.player, 1);
  // player 1 responds with 'chain' -> its effects open a NEW window for player 0 (counter-the-counter)
  const r1 = perform(g, { type: 'chain', actor: c1.id, player: 1 });
  assert.equal(r1.ok, true);
  assert.ok(g.prompt, 'a new window was reopened by the response');
  assert.equal(g.prompt.player, 0, 'back to player 0 — the chain can continue');
  // player 0 counters again -> new window for player 1
  const r0 = perform(g, { type: 'chain', actor: c0.id, player: 0 });
  assert.equal(r0.ok, true);
  assert.equal(g.prompt.player, 1, 'alternating re-entrant chain works');
});

test('queuePrompt: advance skips rescue asks for an entity that is already saved', () => {
  const g = createGame({ seed: 1, seatOrder: [1, 0] });
  installRescueField(g, [1, 0]);
  const m = spawn(g, 0, { stats: { hp: 1, maxHp: 1 }, tags: ['player'] });
  const peach = spawn(g, 1, { area: 'hand' });
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: m.id }, amount: 1 });
  assert.equal(g.prompt.player, 1);
  perform(g, { type: 'rescue', actor: peach.id, player: 1, target: { kind: 'entity', id: m.id } });
  // entity saved; any queued ask for the other seat must be skipped, not opened
  assert.equal(g.prompt, undefined);
  assert.equal(g.promptQueue.length, 0);
});
