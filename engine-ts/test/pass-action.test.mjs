import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, area } from '../dist/cardengine/index.js';
import { entity, hero } from '../dist/cardengine/state.js';
import { stat, resolveEffect } from '../dist/cardengine/index.js';
import { perform, pass } from '../dist/cardengine/effects.js';

let seq = 930000;
function spawn(g, p, fields = {}) {
  const id = ++seq;
  const e = { id, name: fields.name ?? 'X', owner: p, area: fields.area ?? 'board', stats: { atk: 1, maxHp: 5, hp: 5, cost: 0, ...(fields.stats ?? {}) }, tags: new Set(fields.tags ?? []), data: { kind: fields.kind ?? 'minion', ...(fields.data ?? {}) }, damage: 0 };
  g.entities.set(id, e); area(g, p, e.area).items.push(id); return e;
}

// 放弃 (pass) is an ACTION, not a side-door: it flows through perform(), can carry consequences, and
// is rejected outside a window.

test('pass is an action: rejected when no window is open', () => {
  const g = createGame({ seed: 1 });
  const res = perform(g, { type: 'pass', actor: hero(g, 1).id, player: 1 });
  assert.equal(res.ok, false);
  assert.match(res.reason, /nothing to pass|no window/);
});

test('pass carries consequences (onPass): declining a 闪 prompt costs you the damage', () => {
  const g = createGame({ seed: 1 });
  const victimHero = hero(g, 1);
  // open a "play 闪 or take 1" window for player 1 with an onPass consequence
  resolveEffect(g, { kind: 'openPrompt', player: 1, reason: 'play 闪?', allow: ['dodge'],
    onPass: [{ kind: 'damage', target: { kind: 'entity', id: victimHero.id }, amount: 1 }] });
  const before = stat(g, victimHero, 'hp');
  const res = pass(g, 1); // decline -> onPass fires
  assert.equal(res.ok, true);
  assert.equal(stat(g, victimHero, 'hp'), before - 1, 'the onPass damage was applied by passing');
  assert.equal(g.prompt, undefined, 'window closed');
});

test('responding (not passing) does NOT trigger onPass', async () => {
  const { register } = await import('../dist/cardengine/effects.js');
  const g = createGame({ seed: 1 });
  const victimHero = hero(g, 1);
  const dodge = spawn(g, 1, { area: 'hand', kind: 'spell' });
  register('dodge', {
    can: (_s, a) => a.area === 'hand' ? true : 'not in hand',
    run: (_s, a) => ({ ok: true, effects: [{ kind: 'move', id: a.id, to: 'graveyard' }] }),
  });
  resolveEffect(g, { kind: 'openPrompt', player: 1, reason: 'play 闪?', allow: ['dodge'],
    onPass: [{ kind: 'damage', target: { kind: 'entity', id: victimHero.id }, amount: 3 }] });
  const before = stat(g, victimHero, 'hp');
  const res = perform(g, { type: 'dodge', actor: dodge.id, player: 1 });
  assert.equal(res.ok, true);
  assert.equal(stat(g, victimHero, 'hp'), before, 'no damage — they played 闪');
  assert.equal(g.prompt, undefined);
});

test('pass advances a queued chain (pass is the orderly "decline" for each seat)', () => {
  const g = createGame({ seed: 1 });
  resolveEffect(g, { kind: 'openPrompt', player: 1, reason: 'ask1', allow: ['x'] });
  resolveEffect(g, { kind: 'queuePrompt', player: 0, reason: 'ask2', allow: ['x'] });
  assert.equal(g.prompt.player, 1);
  pass(g, 1);
  assert.equal(g.prompt.player, 0, 'chain advanced by passing');
  pass(g, 0);
  assert.equal(g.prompt, undefined);
});
