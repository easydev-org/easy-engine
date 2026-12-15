import test from 'node:test';
import assert from 'node:assert/strict';
import { World, sprite, text } from '../dist/ecs.js';
import { serialize, deserialize } from '../dist/scene.js';

test('serialize excludes tagged entities', () => {
  const w = new World();
  w.spawn({ name: 'keep' });
  w.spawn({ name: 'drop', tags: ['ui'] });
  const s = serialize(w, { excludeTag: 'ui' });
  assert.equal(s.entities.length, 1);
  assert.equal(s.entities[0].name, 'keep');
});

test('round-trip preserves transform/sprite/text/tags/data', () => {
  const w = new World();
  const e = w.spawn({ name: 'hero', tags: ['a', 'b'] });
  e.transform.pos = { x: 12, y: 34 };
  e.transform.rot = 0.5;
  e.sprite = sprite({ w: 40, h: 60, tint: 0x123456, radius: 8, alpha: 0.75, z: 3, texture: 'hero' });
  e.text = text('Bob', { size: 16, color: 0x00ff00, anchorX: 0, anchorY: 1, bold: true });
  e.data.hp = 10;

  const json = JSON.parse(JSON.stringify(serialize(w)));
  const w2 = new World();
  deserialize(w2, json);
  const r = [...w2.iterate()][0];
  assert.equal(r.name, 'hero');
  assert.equal(r.transform.pos.x, 12);
  assert.equal(r.transform.rot, 0.5);
  assert.equal(r.sprite.texture, 'hero');
  assert.equal(r.sprite.tint, 0x123456);
  assert.equal(r.sprite.radius, 8);
  assert.equal(r.text.content, 'Bob');
  assert.equal(r.text.bold, true);
  assert.deepEqual([...r.tags].sort(), ['a', 'b']);
  assert.equal(r.data.hp, 10);
});

test('parent links round-trip by index', () => {
  const w = new World();
  const p = w.spawn({ name: 'p' });
  p.transform.pos = { x: 100, y: 100 };
  const c = w.spawn({ name: 'c' });
  c.transform.parent = p.id;
  const w2 = new World();
  deserialize(w2, JSON.parse(JSON.stringify(serialize(w))));
  const kids = [...w2.iterate()];
  const child = kids.find(e => e.name === 'c');
  const parent = kids.find(e => e.name === 'p');
  assert.equal(child.transform.parent, parent.id);
});

test('deserialize keepTag preserves protected entities', () => {
  const w = new World();
  w.spawn({ name: 'ui', tags: ['ui'] });
  w.spawn({ name: 'game' });
  deserialize(w, { version: 1, entities: [] }, { keepTag: 'ui' });
  const names = [...w.iterate()].map(e => e.name);
  assert.ok(names.includes('ui'), 'ui preserved');
  assert.ok(!names.includes('game'), 'game cleared');
});
