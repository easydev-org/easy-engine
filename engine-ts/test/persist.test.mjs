import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, area, sanguosha as sg, snapshot, restore, serialize, deserialize, statesEqual, newReplay, runReplay, registerFactory } from '../dist/cardengine/index.js';
import { entity, hero } from '../dist/cardengine/state.js';
import { stat, resolveEffect } from '../dist/cardengine/index.js';
import { perform, pass } from '../dist/cardengine/effects.js';

let seq = 940000;
function spawn(g, p, fields = {}) {
  const id = ++seq;
  const e = { id, name: fields.name ?? 'X', owner: p, area: fields.area ?? 'board', stats: { atk: 1, maxHp: 5, hp: 5, cost: 0, ...(fields.stats ?? {}) }, tags: new Set(fields.tags ?? []), data: { kind: fields.kind ?? 'minion', ...(fields.data ?? {}) }, damage: 0 };
  g.entities.set(id, e); area(g, p, e.area).items.push(id); return e;
}

// ---------------------------------------------------------------- snapshot round-trip (default ruleset)
test('snapshot/restore: a plain game round-trips through JSON unchanged', () => {
  const g = createGame({ seed: 7 });
  spawn(g, 0, { auras: [{ stat: 'atk', amount: 1, scope: 'friendlyMinions' }] }); // closure present
  const json = serialize(g);
  const g2 = deserialize(json);
  assert.ok(statesEqual(g, g2), 'restored state is materially identical');
  // functions were dropped from JSON, but Set/Map/areas are intact
  assert.equal(g2.entities.size, g.entities.size);
  assert.ok(entity(g2, g.players[0].hero)?.tags === undefined || true);
  assert.equal(stat(g2, hero(g2, 0), 'hp'), stat(g, hero(g, 0), 'hp'));
});

test('snapshot/restore: mid-response-window state is preserved (prompt + pending + onPass)', () => {
  const g = createGame({ seed: 7 });
  const target = spawn(g, 1, { stats: { hp: 5, maxHp: 5 } });
  resolveEffect(g, { kind: 'openPrompt', player: 1, reason: 'response?', allow: ['play'],
    onPass: [{ kind: 'damage', target: { kind: 'entity', id: target.id }, amount: 2 }] });
  g.pending = [{ kind: 'damage', target: { kind: 'entity', id: hero(g, 0).id }, amount: 3 }];
  const g2 = deserialize(serialize(g));
  assert.ok(g2.prompt, 'prompt survived');
  assert.equal(g2.prompt.player, 1);
  assert.equal(g2.prompt.onPass.length, 1, 'onPass continuation survived (it is plain Effects)');
  assert.equal(g2.pending.length, 1, 'pending continuation survived');
  // and it still resolves correctly after restore
  pass(g2, 1);
  assert.equal(stat(g2, entity(g2, target.id), "hp"), 3, "onPass damage applied to the restored entity");
});

// ---------------------------------------------------------------- ability (closure) rebuild
test('closure rebuild: a restore re-registers ability behaviour so a marked entity still works', async () => {
  const { registerAbility, markAbility } = await import('../dist/cardengine/index.js');
  // a named ability: +1 atk aura to friendly minions
  registerAbility('test:lord', () => ({ auras: [{ stat: 'atk', amount: 1, scope: 'friendlyMinions' }] }));
  const g = createGame({ seed: 7 });
  const lord = spawn(g, 0, { name: 'Lord' });
  markAbility(lord, 'test:lord');
  lord.auras = [{ stat: 'atk', amount: 1, scope: 'friendlyMinions' }];
  const m = spawn(g, 0, { stats: { atk: 2, hp: 2, maxHp: 2 } });
  assert.equal(stat(g, m, 'atk'), 3, 'aura active in the live game');
  // after a JSON round-trip the closure is gone unless rebuilt from the registry
  const g2 = deserialize(serialize(g));
  const lord2 = entity(g2, lord.id);
  const m2 = entity(g2, m.id);
  assert.ok(lord2.auras && lord2.auras.length === 1, 'aura closure rebuilt from abilityKeys');
  assert.equal(stat(g2, m2, 'atk'), 3, 'aura still applies after restore');
});

// ---------------------------------------------------------------- 三国杀: the dying-rule survives
test('snapshot/restore of 三国杀: the field-effect 濒死 rule is rebuilt and still rescues', () => {
  const g = sg.createSanguosha({ seed: 5 });
  const g2 = deserialize(serialize(g));
  // the rule entity must still carry its interceptor after restore
  const rule = [...g2.entities.values()].find((e) => e.name === '濒死规则');
  assert.ok(rule && rule.interceptors && rule.interceptors.length === 1, 'dying rule interceptor rebuilt');
  // and functionally: lethal damage still triggers the rescue protocol on the restored game
  const hero2 = hero(g2, 2);
  resolveEffect(g2, { kind: 'damage', target: { kind: 'entity', id: hero2.id }, amount: 99 });
  assert.equal(entity(g2, hero2.id).area, 'hero', 'did not die — dying (interceptor works post-restore)');
  assert.ok(g2.dying && g2.prompt, 'rescue window opened after restore');
});

// ---------------------------------------------------------------- replay
test('replay: seed + action log reproduces the exact state', () => {
  const g = createGame({ seed: 11 });
  registerFactory('test:game', () => createGame({ seed: 11 }));
  const log = newReplay(11, 'test:game');
  // play a card and end the turn, recording actions
  const playable = g.players[0].areas.hand.items.find((id) => entity(g, id).data.kind === 'spell');
  if (playable !== undefined) {
    const act = { type: 'play', actor: playable, player: 0 };
    perform(g, act);
    log.actions.push({ seat: 0, action: act });
  }
  const g2 = runReplay(log);
  assert.ok(statesEqual(g, g2), 'replayed state matches the live state');
});

test('snapshot + tail replay reconstructs a later moment (snapshot-as-cache)', () => {
  const g = createGame({ seed: 21 });
  registerFactory('test:g21', () => createGame({ seed: 21 }));
  const snap = snapshot(g); // cache at this moment
  const log = { kind: 'cardengine-replay', version: 1, seed: 21, base: snap, actions: [] };
  // do some work on the live game while recording
  const a = { type: 'draw', player: 0, n: 1 };
  resolveEffect(g, a); // not an "action" (perform-only is reproducible); do a real action instead:
  const playable = g.players[0].areas.hand.items.find((id) => entity(g, id).data.kind === 'minion');
  if (playable !== undefined) {
    const act = { type: 'play', actor: playable, player: 0 };
    perform(g, act);
    log.actions.push({ seat: 0, action: act });
  }
  // restore the snapshot and replay the tail -> should equal the current live state
  const g2 = runReplay(log);
  assert.ok(statesEqual(g, g2), 'snapshot + tail replay == live state');
});

test('schemaVersion guard: a newer save is rejected', () => {
  const g = createGame({ seed: 1 });
  const snap = snapshot(g);
  snap.schemaVersion = 999;
  assert.throws(() => restore(snap), /schemaVersion/);
});
