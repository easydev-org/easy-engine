import test from 'node:test';
import assert from 'node:assert/strict';
import { clamp, lerp, dist, pointInRect, pointInCircle, Ease } from '../dist/types.js';

test('clamp bounds', () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-1, 0, 10), 0);
  assert.equal(clamp(99, 0, 10), 10);
});

test('lerp interpolates', () => {
  assert.equal(lerp(0, 10, 0), 0);
  assert.equal(lerp(0, 10, 1), 10);
  assert.equal(lerp(0, 10, 0.5), 5);
});

test('dist euclidean', () => {
  assert.equal(dist({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
});

test('pointInRect', () => {
  const r = { x: 0, y: 0, w: 10, h: 10 };
  assert.equal(pointInRect(5, 5, r), true);
  assert.equal(pointInRect(10, 10, r), true);
  assert.equal(pointInRect(11, 5, r), false);
});

test('pointInCircle', () => {
  assert.equal(pointInCircle(0, 0, 0, 0, 5), true);
  assert.equal(pointInCircle(4, 0, 0, 0, 5), true);
  assert.equal(pointInCircle(6, 0, 0, 0, 5), false);
});

test('ease functions hit endpoints', () => {
  for (const f of Object.values(Ease)) {
    assert.ok(Math.abs(f(0)) < 1e-9, 'ease(0) ~ 0');
    assert.ok(Math.abs(f(1) - 1) < 1e-9, 'ease(1) ~ 1');
  }
});
