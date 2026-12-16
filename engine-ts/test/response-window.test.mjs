import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, area, act } from '../dist/cardengine/index.js';
import { entity, hero, resource, entityResource } from '../dist/cardengine/state.js';
import { stat, resolveEffect, drainPending } from '../dist/cardengine/index.js';
import { perform, pass } from '../dist/cardengine/effects.js';

// Scenario: player 0 plays a spell that opens a response window for player 1 (out of turn),
// letting player 1 play a counterspell. If they respond, the countered effect's remaining effects
// resolve AFTER their response; if they pass, resolution continues.

let seq = 800000;
function spawn(g, p, fields = {}) {
  const id = ++seq;
  const e = { id, name: fields.name ?? 'X', owner: p, area: fields.area ?? 'board', stats: { atk: 1, maxHp: 5, hp: 5, cost: 0, ...(fields.stats ?? {}) }, tags: new Set(), data: { kind: 'minion', ...(fields.data ?? {}) }, damage: 0 };
  g.entities.set(id, e); area(g, p, e.area).items.push(id); return e;
}

test('openPrompt pauses resolution and opens a window for a player to act out of turn', () => {
  const g = createGame({ seed: 1 });
  // it is player 0's turn; open a window for player 1
  assert.equal(g.turn.active, 0);
  g.pending = [{ kind: 'damage', target: { kind: 'entity', id: hero(g, 1).id }, amount: 3 }];
  resolveEffect(g, { kind: 'openPrompt', player: 1, reason: 'counter?', allow: ['play'] });
  assert.ok(g.prompt, 'prompt opened');
  assert.equal(g.prompt.player, 1);
  assert.equal(g.pending.length, 1, 'remaining effect stashed as continuation');
  // hero did NOT take the damage yet (paused before it)
  assert.equal(stat(g, hero(g, 1), 'hp'), 30);
});

test('out-of-turn response is allowed only for the prompted player, then continuation runs', () => {
  const g = createGame({ seed: 1 });
  // give player 1 a spell in hand they can counter with, and mana
  const spell = spawn(g, 1, { area: 'hand', data: { kind: 'spell' }, stats: { cost: 0 } });
  spell.data.dmg = 0;
  resource(g, 1, 'mana').cur = 5;
  g.pending = [{ kind: 'damage', target: { kind: 'entity', id: hero(g, 0).id }, amount: 3 }];
  resolveEffect(g, { kind: 'openPrompt', player: 1, reason: 'counter?', allow: ['play'] });

  // player 0 (not the prompted player) cannot act out of turn
  const wrong = perform(g, { type: 'play', actor: spell.id, player: 0 });
  assert.equal(wrong.ok, false);

  // player 1 (prompted) plays their card -> window closes, pending (the 3 damage) still resolves
  const res = perform(g, { type: 'play', actor: spell.id, player: 1 });
  assert.equal(res.ok, true, 'prompted player can act out of turn');
  assert.equal(g.prompt, undefined, 'window closed after responding');
  assert.equal(g.pending.length, 0, 'continuation drained');
  assert.equal(stat(g, hero(g, 0), 'hp'), 27, 'paused damage then applied after the response');
});

test('pass(): prompted player declines -> window closes, continuation resolves', () => {
  const g = createGame({ seed: 1 });
  g.pending = [{ kind: 'damage', target: { kind: 'entity', id: hero(g, 0).id }, amount: 4 }];
  resolveEffect(g, { kind: 'openPrompt', player: 1, reason: 'counter?', allow: ['play'] });
  const bad = pass(g, 0); // not the prompted player
  assert.equal(bad.ok, false);
  const ok = pass(g, 1);
  assert.equal(ok.ok, true);
  assert.equal(g.prompt, undefined);
  assert.equal(stat(g, hero(g, 0), 'hp'), 26, 'damage applied after the pass');
});

test('actions outside the allowed set are rejected during a window', () => {
  const g = createGame({ seed: 1 });
  const m = spawn(g, 1, { area: 'board', stats: { atk: 2 } }); // a board minion that could attack
  { const r = entityResource(m, 'actions'); r.max = Math.max(r.max,1); r.cur = 1; }
  resolveEffect(g, { kind: 'openPrompt', player: 1, reason: 'only spells', allow: ['play'] });
  const res = perform(g, { type: 'attack', actor: m.id, player: 1, target: { kind: 'entity', id: hero(g, 0).id } });
  assert.equal(res.ok, false);
  assert.match(res.reason, /not allowed/);
});

test('drainPending resolves when no prompt is open', () => {
  const g = createGame({ seed: 1 });
  g.pending = [{ kind: 'damage', target: { kind: 'entity', id: hero(g, 0).id }, amount: 2 }];
  drainPending(g);
  assert.equal(g.pending.length, 0);
  assert.equal(stat(g, hero(g, 0), 'hp'), 28);
});
