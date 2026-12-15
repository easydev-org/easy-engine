import test from 'node:test';
import assert from 'node:assert/strict';
import { World, sprite, text } from '../dist/ecs.js';

test('spawn / despawn / iterate', () => {
  const w = new World();
  const a = w.spawn({ name: 'a' });
  const b = w.spawn({ name: 'b' });
  assert.equal(w.count(), 2);
  assert.deepEqual([...w.iterate()].map(e => e.name), ['a', 'b']);
  w.despawn(a);
  assert.equal(w.count(), 1);
  assert.deepEqual([...w.iterate()].map(e => e.name), ['b']);
});

test('byTag filters', () => {
  const w = new World();
  w.spawn({ tags: ['x'] });
  w.spawn({ tags: ['y'] });
  w.spawn({ tags: ['x', 'y'] });
  assert.equal(w.byTag('x').length, 2);
  assert.equal(w.byTag('y').length, 2);
});

test('worldPos applies parent chain', () => {
  const w = new World();
  const p = w.spawn();
  p.transform.pos = { x: 100, y: 50 };
  const c = w.spawn();
  c.transform.pos = { x: 10, y: 5 };
  c.transform.parent = p.id;
  const gp = { x: w.worldPos(c).x, y: w.worldPos(c).y };
  assert.equal(gp.x, 110);
  assert.equal(gp.y, 55);
});

test('sprite() fills defaults', () => {
  const s = sprite({ w: 10, h: 20 });
  assert.equal(s.kind, 'sprite');
  assert.equal(s.tint, 0xffffff);
  assert.equal(s.alpha, 1);
  assert.equal(s.radius, 0);
  assert.equal(s.z, 0);
});

test('text() fills defaults + overrides', () => {
  const t = text('hi', { size: 20, color: 0xff0000, bold: true });
  assert.equal(t.content, 'hi');
  assert.equal(t.size, 20);
  assert.equal(t.color, 0xff0000);
  assert.equal(t.bold, true);
  assert.equal(t.anchorX, 0.5);
});

test('clear empties world', () => {
  const w = new World();
  w.spawn(); w.spawn();
  w.clear();
  assert.equal(w.count(), 0);
  assert.equal([...w.iterate()].length, 0);
});
