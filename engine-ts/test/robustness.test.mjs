import test from 'node:test';
import assert from 'node:assert/strict';
import { fitScale, runStepLoop, accumulatorSteps } from '../dist/logic.js';
import { World, sprite } from '../dist/ecs.js';

// ---- resize / fitScale ----
test('fitScale preserves aspect and fits inside viewport', () => {
  // 800x600 game in a 1600x600 viewport -> limited by height
  const k = fitScale(1600, 600, 800, 600);
  assert.equal(k, 1); // height-limited: 600/600=1, 1600/800=2 -> min 1
  const k2 = fitScale(400, 300, 800, 600); // half size
  assert.equal(k2, 0.5);
});

test('fitScale letterboxes the smaller axis', () => {
  const k = fitScale(1000, 1000, 640, 480); // square viewport, 4:3 game
  assert.ok(Math.abs(k - Math.min(1000 / 640, 1000 / 480)) < 1e-9);
});

test('fitScale guards zero dimensions', () => {
  assert.equal(fitScale(800, 600, 0, 0), 1);
  assert.equal(fitScale(0, 0, 640, 480), 1); // k=0 -> falls back to 1
});

// ---- entity scaling / perf smoke ----
test('spawning 5000 entities is fast and iterable', () => {
  const w = new World();
  const t0 = performance.now();
  for (let i = 0; i < 5000; i++) {
    const e = w.spawn({ name: `e${i}` });
    e.transform.pos.x = i; e.transform.pos.y = i;
    e.sprite = sprite({ w: 8, h: 8, tint: 0xffffff });
  }
  const t1 = performance.now();
  assert.equal(w.count(), 5000);
  let n = 0;
  for (const _ of w.iterate()) n++;
  assert.equal(n, 5000);
  // generous bound so CI machines never flake; the point is "not pathological"
  assert.ok(t1 - t0 < 2000, `spawn+iterate 5000 took ${(t1 - t0).toFixed(1)}ms (< 2000)`);
});

test('worldPos over a 5000-entity world is O(1) per lookup (no scan)', () => {
  const w = new World();
  const ents = [];
  for (let i = 0; i < 5000; i++) { const e = w.spawn(); e.transform.pos.x = i; ents.push(e); }
  const target = ents[4999];
  const t0 = performance.now();
  for (let i = 0; i < 10000; i++) w.worldPos(target);
  const t1 = performance.now();
  assert.ok(t1 - t0 < 500, `10000 worldPos took ${(t1 - t0).toFixed(1)}ms (< 500)`);
});

test('fixed-step loop handles a 1-second dt in bounded time (hitch recovery)', () => {
  let steps = 0;
  const t0 = performance.now();
  const r = runStepLoop(0, 1.0, 1 / 60, { step: () => steps++ }, 0.1); // dt clamped to 0.1
  const t1 = performance.now();
  assert.ok(r.steps <= 7, `clamped to ~6 steps (got ${r.steps})`);
  assert.ok(t1 - t0 < 100, 'hitch recovery is instant');
});

test('accumulator stays stable across 10000 varied frames', () => {
  let acc = 0; let total = 0;
  for (let i = 0; i < 10000; i++) {
    const dt = 0.016 + (i % 3) * 0.001;
    const r = accumulatorSteps(acc, dt, 1 / 60);
    acc = r.acc; total += r.steps;
  }
  assert.ok(total > 5000 && total < 12000, `~10k steps over 10k frames (got ${total})`);
  assert.ok(acc >= 0 && acc < 1 / 60, 'residual bounded');
});
