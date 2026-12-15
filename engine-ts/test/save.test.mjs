import test from 'node:test';
import assert from 'node:assert/strict';
import { World, sprite, text } from '../dist/ecs.js';
import { SaveManager, MemoryStorage, migrate, SAVE_VERSION } from '../dist/save.js';

function sceneWorld() {
  const w = new World();
  const a = w.spawn({ name: 'hero' }); a.transform.pos.x = 12; a.transform.pos.y = 34;
  a.sprite = sprite({ w: 32, h: 32, tint: 0x123456 });
  const t = w.spawn({ name: 'label' }); t.text = text('hi', { size: 16 });
  return w;
}

test('save -> load round-trips a scene', () => {
  const store = new MemoryStorage();
  const mgr = new SaveManager(store);
  const w = sceneWorld();
  mgr.save('slot1', w, { now: 1000 });
  const w2 = new World();
  const env = mgr.loadInto('slot1', w2);
  assert.ok(env);
  assert.equal(env.v, SAVE_VERSION);
  assert.equal(env.savedAt, 1000);
  const names = [...w2.iterate()].map((e) => e.name).sort();
  assert.deepEqual(names, ['hero', 'label']);
  const hero = [...w2.iterate()].find((e) => e.name === 'hero');
  assert.equal(hero.transform.pos.x, 12);
  assert.equal(hero.sprite.tint, 0x123456);
});

test('save persists optional state alongside the scene', () => {
  const mgr = new SaveManager(new MemoryStorage());
  const w = sceneWorld();
  mgr.save('s', w, { state: { score: 42, level: 3 } });
  const env = mgr.load('s');
  assert.equal(env.state.score, 42);
  assert.equal(env.state.level, 3);
});

test('slots are isolated and clearable', () => {
  const mgr = new SaveManager(new MemoryStorage());
  const w = sceneWorld();
  mgr.save('a', w); mgr.save('b', w);
  assert.equal(mgr.has('a'), true);
  assert.equal(mgr.has('b'), true);
  mgr.clear('a');
  assert.equal(mgr.has('a'), false);
  assert.equal(mgr.has('b'), true);
});

test('load of a missing slot returns undefined', () => {
  const mgr = new SaveManager(new MemoryStorage());
  assert.equal(mgr.load('nope'), undefined);
});

test('excludeTag keeps UI out of the saved scene', () => {
  const mgr = new SaveManager(new MemoryStorage());
  const w = new World();
  w.spawn({ name: 'game' });
  w.spawn({ name: 'widget', tags: ['ui'] });
  mgr.save('s', w, { excludeTag: 'ui' });
  const env = mgr.load('s');
  assert.equal(env.scene.entities.length, 1);
  assert.equal(env.scene.entities[0].name, 'game');
});

test('loadInto with keepTag preserves UI entities in the live world', () => {
  const mgr = new SaveManager(new MemoryStorage());
  const saved = new World();
  saved.spawn({ name: 'game' });
  mgr.save('s', saved, { excludeTag: 'ui' });
  const live = new World();
  live.spawn({ name: 'widget', tags: ['ui'] });
  mgr.loadInto('s', live, { keepTag: 'ui' });
  const names = [...live.iterate()].map((e) => e.name).sort();
  assert.deepEqual(names, ['game', 'widget']);
});

// ---- versioning / migration ----
test('migrate upgrades a v0 (legacy) save to current', () => {
  const legacy = { kind: 'easy-engine-save', v: 0, savedAt: 5, data: { version: 1, entities: [{ id: 1, name: 'old', x: 1, y: 2 }] } };
  const env = migrate(legacy);
  assert.ok(env);
  assert.equal(env.v, SAVE_VERSION);
  assert.equal(env.scene.entities[0].name, 'old');
});

test('migrate accepts a current v1 envelope unchanged', () => {
  const cur = { kind: 'easy-engine-save', v: 1, savedAt: 9, scene: { version: 1, entities: [] }, state: { score: 1 } };
  const env = migrate(cur);
  assert.equal(env.v, 1);
  assert.equal(env.state.score, 1);
});

test('migrate rejects an unknown/newer version', () => {
  assert.equal(migrate({ kind: 'easy-engine-save', v: 999, scene: { version: 1, entities: [] } }), undefined);
});

test('migrate rejects non-save junk', () => {
  assert.equal(migrate(null), undefined);
  assert.equal(migrate({ hello: 'world' }), undefined);
  assert.equal(migrate({ kind: 'other', v: 1 }), undefined);
});

test('load survives corrupt JSON in the slot', () => {
  const store = new MemoryStorage();
  store.setItem('easy-engine:bad', '{ not json');
  const mgr = new SaveManager(store);
  assert.equal(mgr.load('bad'), undefined);
});
