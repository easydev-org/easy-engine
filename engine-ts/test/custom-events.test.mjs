import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, area } from '../dist/cardengine/index.js';
import { entity, hero } from '../dist/cardengine/state.js';
import { stat, resolveEffect } from '../dist/cardengine/index.js';

let seq = 960000;
function spawn(g, p, fields = {}) {
  const id = ++seq;
  const e = { id, name: fields.name ?? 'X', owner: p, area: fields.area ?? 'board', stats: { atk: 1, maxHp: 5, hp: 5, cost: 0, ...(fields.stats ?? {}) }, tags: new Set(fields.tags ?? []), data: { kind: fields.kind ?? 'minion', ...(fields.data ?? {}) }, damage: 0 };
  g.entities.set(id, e); area(g, p, e.area).items.push(id); return e;
}

// A ruleset can define its OWN events: raise a named event, and any trigger with on === name fires.
test('custom events: a raise emits a named event and a matching trigger fires (depth-first)', () => {
  const g = createGame({ seed: 1 });
  const watcher = spawn(g, 0, { name: 'Watcher' });
  const log = [];
  watcher.triggers = [{ on: 'combo', run: (_s, ev) => { log.push(ev.data?.n); return []; } }];
  resolveEffect(g, { kind: 'raise', name: 'combo', data: { n: 7 } });
  assert.deepEqual(log, [7], 'trigger subscribed to the custom event name fired with its payload');
});

test('custom events: unrelated triggers ignore a custom event (only the matching name fires)', () => {
  const g = createGame({ seed: 1 });
  const w = spawn(g, 0, {});
  const fired = [];
  w.triggers = [
    { on: 'combo', run: () => { fired.push('combo'); return []; } },
    { on: 'damage', run: () => { fired.push('damage'); return []; } },
  ];
  resolveEffect(g, { kind: 'raise', name: 'combo' });
  assert.deepEqual(fired, ['combo']);
});

test('custom events: a trigger fired by a custom event can raise another (chains), depth-first', () => {
  const g = createGame({ seed: 1 });
  const a = spawn(g, 0, { name: 'A' });
  const b = spawn(g, 0, { name: 'B' });
  const order = [];
  a.triggers = [{ on: 'ping', run: () => { order.push('A'); return [{ kind: 'raise', name: 'pong' }]; } }];
  b.triggers = [{ on: 'pong', run: () => { order.push('B'); return []; } }];
  resolveEffect(g, { kind: 'raise', name: 'ping' });
  assert.deepEqual(order, ['A', 'B'], 'ping fired A which raised pong which fired B');
});

test('custom event payload is visible to the trigger (data passthrough)', () => {
  const g = createGame({ seed: 1 });
  const w = spawn(g, 0, {});
  let seen;
  w.triggers = [{ on: 'roll', run: (_s, ev) => { seen = ev.data; return []; } }];
  resolveEffect(g, { kind: 'raise', name: 'roll', data: { value: 6, kind: 'dice' } });
  assert.deepEqual(seen, { value: 6, kind: 'dice' });
});

test('custom events are emitted as events (observable in the returned event list)', () => {
  const g = createGame({ seed: 1 });
  const evs = resolveEffect(g, { kind: 'raise', name: 'combatStart', data: { round: 1 } });
  const custom = evs.find((e) => e.type === 'custom');
  assert.ok(custom && custom.name === 'combatStart' && custom.data.round === 1);
});

test('built-in events still work unchanged (no regression)', () => {
  const g = createGame({ seed: 1 });
  const w = spawn(g, 0, {});
  let dmgSeen = 0;
  w.triggers = [{ on: 'damage', run: () => { dmgSeen++; return []; } }];
  resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: w.id }, amount: 1 });
  assert.equal(dmgSeen, 1, 'damage trigger still fires on built-in damage events');
});
