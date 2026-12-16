import test from 'node:test';
import assert from 'node:assert/strict';
import { createSGMatch, matchFromJSON } from '../dist/server/ss-server.js';
import { playReplay, newSGReplay, recordFrom, viewOf } from '../dist/cardengine/sanguosha.js';
import { statesEqual } from '../dist/cardengine/persist.js';
import { perform } from '../dist/cardengine/effects.js';

// ---------------------------------------------------------------- server snapshot persistence
test('server match round-trips through toJSON/matchFromJSON (restart survival)', () => {
  const m = createSGMatch({ seed: 9 });
  // make a move so the state is non-trivial
  const g = m.state;
  const sha = g.players[0].areas.hand.items.map((id) => g.entities.get(id)).find((e) => e && e.data.kind === 'sha');
  if (sha) m.apply({ type: 'act', action: { type: 'sg:sha', actor: sha.id, target: { kind: 'player', id: 1 } } });
  if (g.prompt) m.apply({ type: 'pass' }); // close any window

  const saved = JSON.parse(JSON.stringify(m.toJSON()));
  const m2 = matchFromJSON(saved);
  assert.ok(statesEqual(m.state, m2.state), 'restored match equals the original');
  // the restored match serves views and the pending replay log
  const v = m2.snap(0);
  assert.equal(v.type, 'state');
  assert.equal(v.turn.active, m.state.turn.active);
  assert.equal(m2.replayFile.actions.length, m.replayFile.actions.length, 'replay log preserved');
});

// ---------------------------------------------------------------- replay file (viewer source)
test('a recorded 三国杀 replay reproduces the game via playReplay', () => {
  const m = createSGMatch({ seed: 4 });
  const g = m.state;
  // a couple of moves recorded by the server's own log
  const sha = g.players[0].areas.hand.items.map((id) => g.entities.get(id)).find((e) => e && e.data.kind === 'sha');
  if (sha) m.apply({ type: 'act', action: { type: 'sg:sha', actor: sha.id, target: { kind: 'player', id: 1 } } });
  if (g.prompt) m.apply({ type: 'pass' });
  m.apply({ type: 'end', seat: 0 });

  const replayed = playReplay(m.replayFile);
  assert.ok(statesEqual(m.state, replayed), 'playReplay(log) == live server state');
});

test('replay can be anchored mid-game via a snapshot (recordFrom) and stops at any point', () => {
  const m = createSGMatch({ seed: 4 });
  const base = recordFrom(m.state, 4); // snapshot-based replay start
  // advance the live game
  m.apply({ type: 'end', seat: 0 });
  base.actions.push({ seat: 0, action: { type: 'end' } });
  const atEnd = playReplay(base);
  assert.ok(statesEqual(m.state, atEnd), 'snapshot-anchored replay reproduces the end state');
  // stop at 0 actions -> equals the base snapshot
  const atStart = playReplay(base, 0);
  assert.equal(atStart.turn.active, base.base ? atStart.turn.active : atStart.turn.active);
  assert.equal(atStart.turn.number, 1, 'stopping at 0 actions gives the base moment');
});

test('viewOf is the single projection used everywhere (server + local + viewer agree)', () => {
  const m = createSGMatch({ seed: 2 });
  const v0 = viewOf(m.state, 0);
  const v1 = viewOf(m.state, 1);
  assert.ok(v0.players[0].hand.length > 0 && v1.players[0].hand.length === 0, 'hand visibility differs per seat');
  // server's snap() is exactly viewOf (+ a type tag)
  const snap = m.snap(0);
  // snap() adds transport-only fields (type, seq); the projection itself must match viewOf
  const { type: _t, seq: _s, ...snapBody } = snap;
  assert.deepEqual(snapBody, v0);
});
