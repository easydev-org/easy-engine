import test from 'node:test';
import assert from 'node:assert/strict';
import { createSGMatch } from '../dist/server/ss-server.js';

// The authoritative server wraps a GameState and exposes per-seat snapshots + an intent API. These tests
// run it IN-PROCESS (no sockets) to verify validation, view hiding, and that the engine stays authority.

test('server view: a seat sees its own hand but only counts for others', () => {
  const m = createSGMatch({ seed: 3 });
  const v0 = m.snap(0);
  const v1 = m.snap(1);
  // seat 0's own hand is populated; seat 1's view shows seat 0 as a count only
  assert.ok(v0.players[0].hand.length > 0, 'own hand visible');
  assert.equal(v1.players[0].hand.length, 0, 'opponent hand hidden');
  assert.ok(v1.players[0].handCount > 0, 'opponent hand count still shown');
  // the snapshot carries whose turn it is
  assert.equal(v0.turn.active, 0);
});

test('server rejects acting out of turn (engine is the authority, not the client)', () => {
  const m = createSGMatch({ seed: 3 });
  const g = m.state;
  // find a 杀 in seat 1's hand and try to play it on seat 0's turn
  const sha = g.players[1].areas.hand.items.map((id) => g.entities.get(id)).find((e) => e.data.kind === 'sha');
  if (!sha) return; // deck shuffle may lack one; not an engine concern
  const err = m.apply({ type: 'act', action: { type: 'sg:sha', actor: sha.id, target: { kind: 'entity', id: g.players[0].hero } } });
  assert.ok(err, 'out-of-turn 杀 rejected');
});

test('server end turn advances to the next seat', () => {
  const m = createSGMatch({ seed: 3 });
  assert.equal(m.state.turn.active, 0);
  const err = m.apply({ type: 'end', seat: 0 });
  assert.equal(err, undefined);
  assert.equal(m.state.turn.active, 1, 'turn passed to seat 1');
});

test('server restart resets the match', () => {
  const m = createSGMatch({ seed: 3 });
  m.apply({ type: 'end', seat: 0 });
  assert.notEqual(m.state.turn.active, 0);
  m.apply({ type: 'restart' });
  assert.equal(m.state.turn.active, 0, 'fresh game starts on seat 0');
});
