import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, area } from '../dist/cardengine/index.js';
import { entity, hero } from '../dist/cardengine/state.js';
import { stat, resolveEffect } from '../dist/cardengine/index.js';

// LIFO stack: a counterspell resolves BEFORE the spell it targets (last-in-first-out), so it can cancel it.

test('LIFO: the last item pushed resolves first', () => {
  const g = createGame({ seed: 1 });
  const done = [];
  resolveEffect(g, { kind: 'pushStack', label: 'A', effects: [{ kind: 'raise', name: 'didA' }] });
  resolveEffect(g, { kind: 'pushStack', label: 'B', effects: [{ kind: 'raise', name: 'didB' }] });
  const w = [...g.entities.values()].find((e) => e.owner === 0 && e.tags.has('player')) ?? hero(g, 0);
  w.triggers = [{ on: 'didA', run: () => { done.push('A'); return []; } }, { on: 'didB', run: () => { done.push('B'); return []; } }];
  resolveEffect(g, { kind: 'resolveStack' });
  assert.deepEqual(done, ['B', 'A'], 'B (pushed last) resolved first');
});

test('LIFO counterspell: a counter pushed after a spell resolves first and cancels the spell', () => {
  const g = createGame({ seed: 1 });
  const victim = hero(g, 1);
  const before = stat(g, victim, 'hp');
  // 1) push the "bolt" (deals 5)
  resolveEffect(g, { kind: 'pushStack', label: 'bolt', effects: [{ kind: 'damage', target: { kind: 'entity', id: victim.id }, amount: 5 }] });
  const boltId = g.stack[0].id;
  // 2) push a counter that targets the bolt: when IT resolves it removes the bolt from the stack
  resolveEffect(g, { kind: 'pushStack', label: 'counterspell', effects: [{ kind: 'counterStack', id: boltId }] });
  // 3) resolve LIFO: counterspell (top) resolves first -> removes bolt -> bolt never resolves
  resolveEffect(g, { kind: 'resolveStack' });
  assert.equal(stat(g, victim, 'hp'), before, 'the countered spell never dealt damage');
  assert.equal(g.stack.length, 0, 'stack drained');
});

test('LIFO without a counter: the spell resolves and deals damage', () => {
  const g = createGame({ seed: 1 });
  const victim = hero(g, 1);
  const before = stat(g, victim, 'hp');
  resolveEffect(g, { kind: 'pushStack', label: 'bolt', effects: [{ kind: 'damage', target: { kind: 'entity', id: victim.id }, amount: 3 }] });
  resolveEffect(g, { kind: 'resolveStack' });
  assert.equal(stat(g, victim, 'hp'), before - 3);
});

test('an item that pushes more resolves newest-first (nesting)', () => {
  const g = createGame({ seed: 1 });
  const order = [];
  const w = [...g.entities.values()].find((e) => e.owner === 0 && e.tags.has('player')) ?? hero(g, 0);
  w.triggers = [{ on: 'mark', run: (_s, ev) => { order.push(String(ev.data?.n)); return []; } }];
  // item A, when it resolves, pushes B; B should resolve before returning
  resolveEffect(g, { kind: 'pushStack', label: 'A', effects: [
    { kind: 'raise', name: 'mark', data: { n: 1 } },
    { kind: 'pushStack', label: 'B', effects: [{ kind: 'raise', name: 'mark', data: { n: 2 } }] },
    { kind: 'resolveStack' },
  ] });
  resolveEffect(g, { kind: 'resolveStack' });
  // A resolves: mark 1, push B, resolveStack -> B pops (mark 2). So 1 then 2.
  assert.deepEqual(order, ['1', '2']);
});

test('counterStack of a missing id is a no-op (safe)', () => {
  const g = createGame({ seed: 1 });
  resolveEffect(g, { kind: 'counterStack', id: 999999 });
  assert.equal(g.stack.length, 0);
});

test('the stack survives snapshot/restore', async () => {
  const { serialize, deserialize } = await import('../dist/cardengine/index.js');
  const g = createGame({ seed: 1 });
  resolveEffect(g, { kind: 'pushStack', label: 'x', effects: [{ kind: 'draw', player: 0, n: 1 }] });
  const g2 = deserialize(serialize(g));
  assert.equal(g2.stack.length, 1);
  assert.equal(g2.stack[0].label, 'x');
  assert.equal(g2.stack[0].effects.length, 1);
});

test('resolveStack pauses if an item opens a prompt (response window)', () => {
  const g = createGame({ seed: 1 });
  resolveEffect(g, { kind: 'pushStack', label: 'p', effects: [{ kind: 'openPrompt', player: 1, reason: 'respond?', allow: ['play'] }] });
  resolveEffect(g, { kind: 'resolveStack' });
  assert.ok(g.prompt, 'the prompt opened and the stack resolution paused');
});
