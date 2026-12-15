import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutRow, columns, anchored, inset } from '../dist/ui.js';

test('layoutRow fits within width, centred', () => {
  const { xs, itemW } = layoutRow({ n: 3, width: 300, itemW: 80, gap: 10, centerX: 150, y: 0 });
  assert.equal(xs.length, 3);
  const first = xs[0] - itemW / 2;
  const last = xs[2] + itemW / 2;
  assert.ok(first >= 0 && last <= 300);
  // symmetric around 150
  assert.ok(Math.abs((xs[0] + xs[2]) / 2 - 150) < 1e-6);
});

test('layoutRow shrinks when overflowing', () => {
  const { itemW } = layoutRow({ n: 6, width: 300, itemW: 80, gap: 10, centerX: 150, y: 0, minItemW: 24 });
  assert.ok(itemW < 80, 'shrunk to fit');
  assert.ok(itemW >= 24);
});

test('columns split a rect', () => {
  const cols = columns({ x: 0, y: 0, w: 300, h: 50 }, 3, 0);
  assert.equal(cols.length, 3);
  assert.equal(cols[0].w, 100);
  assert.equal(cols[2].x, 200);
});

test('anchored positions by anchor', () => {
  const left = anchored(100, 100, 50, 20, 0, 0);
  assert.equal(left.x, 100);
  const centre = anchored(100, 100, 50, 20, 0.5, 0.5);
  assert.equal(centre.x, 75);
  assert.equal(centre.y, 90);
  const right = anchored(100, 100, 50, 20, 1, 1);
  assert.equal(right.x, 50);
});

test('inset pads a rect', () => {
  const r = inset({ x: 0, y: 0, w: 100, h: 80 }, 10);
  assert.deepEqual(r, { x: 10, y: 10, w: 80, h: 60 });
});
