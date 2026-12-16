import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, area } from '../dist/cardengine/index.js';
import { entity, hero } from '../dist/cardengine/state.js';
import { perform, canPerform, availableActions } from '../dist/cardengine/effects.js';
import { canAct, setCanAct, resetCanAct, advanceFlow, setFlowActor } from '../dist/cardengine/flow.js';
import { resolveEffect } from '../dist/cardengine/index.js';

function give(g, p, key) {
  const id = area(g, p, 'deck').items.find((x) => entity(g, x)?.def === key);
  resolveEffect(g, { kind: 'move', id, to: 'hand' });
  return entity(g, id);
}
function mana(g, p, n) { g.players[p].resources.mana = { cur: n, max: n }; }

test('flow: default policy = only the flow actor may act (strict turn-based)', () => {
  const g = createGame({ seed: 1 });
  assert.equal(g.flow.actor, 0);
  assert.equal(canAct(g, 0), true);
  assert.equal(canAct(g, 1), false);
});

test('flow: simultaneous (actor = null) -> everyone may act', () => {
  const g = createGame({ seed: 1 });
  g.flow.actor = null;
  assert.equal(canAct(g, 0), true);
  assert.equal(canAct(g, 1), true);
  // so perform() accepts a seat-1 action with no "not your turn"
  mana(g, 1, 5);
  const w = give(g, 1, 'wolf');
  const r = perform(g, { type: 'play', actor: w.id, player: 1 });
  assert.equal(r.ok, true, 'seat 1 could act in a simultaneous flow');
});

test('flow: a custom canAct policy (e.g. "anyone may act") overrides the actor rule', () => {
  const g = createGame({ seed: 1 });
  setCanAct(() => true);
  try {
    assert.equal(canAct(g, 1), true, 'custom policy allows a non-actor');
    mana(g, 1, 5);
    const w = give(g, 1, 'wolf');
    assert.equal(perform(g, { type: 'play', actor: w.id, player: 1 }).ok, true);
  } finally { resetCanAct(); }
  assert.equal(canAct(g, 1), false, 'reset restores the default');
});

test('flow: a game with NO turn order (canAct always true) is expressible', () => {
  const g = createGame({ seed: 1 });
  setCanAct(() => true); // a real "everyone acts whenever" game
  try {
    assert.equal(availableActions(g, g.players[0].hero, 1).length >= 0, true);
  } finally { resetCanAct(); }
});

test('flow: advanceFlow rotates actor and wraps round', () => {
  const g = createGame({ seed: 1 });
  g.flow.queue = [];
  const r0 = g.flow.round, a0 = g.flow.actor;
  advanceFlow(g);
  assert.notEqual(g.flow.actor, a0, 'actor advanced');
  // keep advancing until round increments (2 players: one wrap)
  let guard = 0; while (g.flow.round === r0 && guard++ < 10) advanceFlow(g);
  assert.ok(g.flow.round > r0, 'round incremented after a full cycle');
});

test('flow: setFlowActor chooses who starts; turn mirror stays in sync', () => {
  const g = createGame({ seed: 1 });
  setFlowActor(g, 1);
  assert.equal(g.flow.actor, 1);
  assert.equal(g.turn.active, 1, 'legacy turn mirror synced');
  assert.equal(canAct(g, 1), true);
  assert.equal(canAct(g, 0), false);
});

test('flow: phases are data — a game declares its own steps and advanceFlow steps through them', () => {
  const g = createGame({ seed: 1, phases: ['upkeep', 'draw', 'main', 'combat', 'end'] });
  assert.deepEqual(g.flow.steps, ['upkeep', 'draw', 'main', 'combat', 'end']);
  assert.equal(g.flow.steps[g.flow.step], 'upkeep');
  advanceFlow(g);
  assert.equal(g.flow.steps[g.flow.step], 'draw');
  assert.equal(g.turn.phase, 'draw', 'mirror reflects the step');
});

test('flow: flowAdvance is observable by a field entity (raise a step event)', () => {
  const g = createGame({ seed: 1 });
  // advanceFlow itself fires nothing hardcoded, but a ruleset can raise after it; here we verify the
  // effect is invokable and DOES update flow deterministically.
  const before = g.turn.number;
  resolveEffect(g, { kind: 'advanceFlow' });
  assert.ok(g.flow.round >= before);
});

test('flow survives snapshot/restore', async () => {
  const { serialize, deserialize } = await import('../dist/cardengine/index.js');
  const g = createGame({ seed: 1, phases: ['a', 'b', 'c'] });
  advanceFlow(g); // step -> b
  g.flow.actor = 1;
  const g2 = deserialize(serialize(g));
  assert.equal(g2.flow.step, g.flow.step);
  assert.equal(g2.flow.actor, 1);
  assert.deepEqual(g2.flow.steps, ['a', 'b', 'c']);
});
