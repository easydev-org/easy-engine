import test from 'node:test';
import assert from 'node:assert/strict';
import { createSanguosha, viewOf, spectatorView, sgEndTurn } from '../dist/cardengine/sanguosha.js';
import { createSGMatch } from '../dist/server/ss-server.js';

// ---------------------------------------------------------------- spectator view (masking)
test('spectatorView masks EVERY hand (no private information) but keeps public state', () => {
  const g = createSanguosha({ seed: 3 });
  const spec = spectatorView(g);
  assert.equal(spec.spectator, true);
  assert.equal(spec.seat, -1, 'spectator has no seat');
  // every hand is empty; hand counts are still visible
  for (const p of spec.players) {
    assert.equal(p.hand.length, 0, `${p.name}'s hand is hidden from a spectator`);
    assert.ok(p.handCount >= 0, 'hand count is public');
  }
  // public info intact
  assert.ok(spec.players.every((p) => p.maxHp > 0));
  assert.equal(typeof spec.turn.active, 'number');
  // prompt is never "yours" for a spectator
  if (spec.prompt) assert.equal(spec.prompt.yours, false);
});

test('a seat view still sees its own hand while spectator masks it (same state)', () => {
  const g = createSanguosha({ seed: 3 });
  const v0 = viewOf(g, 0);
  const spec = spectatorView(g);
  assert.ok(v0.players[0].hand.length > 0, 'seat 0 sees its own hand');
  assert.equal(spec.players[0].hand.length, 0, 'spectator does not see seat 0 hand');
  // both see the SAME public facts
  assert.deepEqual(v0.players.map((p) => p.hp), spec.players.map((p) => p.hp));
  assert.equal(v0.turn.active, spec.turn.active);
});

test('spectator view tracks the game (turn advances, hp changes)', () => {
  const g = createSanguosha({ seed: 3 });
  const before = spectatorView(g);
  sgEndTurn(g);
  const after = spectatorView(g);
  assert.notEqual(after.turn.active, before.turn.active, 'spectator sees the turn move');
  assert.ok(after.turn.number >= before.turn.number);
});

// ---------------------------------------------------------------- server match spectator snapshot
test('server match snap(null) returns the masked spectator projection', () => {
  const m = createSGMatch({ seed: 5 });
  const spec = m.snap(null);
  assert.equal(spec.type, 'state');
  assert.equal(spec.spectator, true);
  assert.ok(spec.players.every((p) => p.hand.length === 0), 'no hands leak to spectators');
  // a real seat snapshot still shows that seat its own hand
  const v0 = m.snap(0);
  assert.ok(v0.players[0].hand.length > 0);
});
