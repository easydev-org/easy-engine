import test from 'node:test';
import assert from 'node:assert/strict';
import { accumulatorSteps, advanceFrame, runStepLoop } from '../dist/logic.js';

// ---- accumulatorSteps ----
test('accumulator produces N whole steps and keeps remainder', () => {
  const r = accumulatorSteps(0, 0.05, 1 / 60); // 0.05s at 1/60 (~0.0167)
  assert.equal(r.steps, 3); // 3*0.0167=0.05
  assert.ok(r.acc < 1 / 60 && r.acc >= 0);
});

test('accumulator carries leftover across calls', () => {
  let acc = 0;
  acc = accumulatorSteps(acc, 0.04, 0.1).acc; // not enough
  assert.equal(acc, 0.04);
  const r = accumulatorSteps(acc, 0.08, 0.1);  // 0.12 total -> 1 step, 0.02 left
  assert.equal(r.steps, 1);
  assert.ok(Math.abs(r.acc - 0.02) < 1e-9);
});

test('accumulator clamps large dt (tab-switch hitch)', () => {
  const r = accumulatorSteps(0, 5.0, 1 / 60, 0.1); // 5s clamped to 0.1
  assert.ok(r.steps <= Math.ceil(0.1 / (1 / 60)) + 1);
});

test('accumulator with zero/negative step is safe', () => {
  const r = accumulatorSteps(1, 0.1, 0);
  assert.equal(r.steps, 0);
});

test('accumulator ignores negative dt', () => {
  const r = accumulatorSteps(0, -1, 0.016);
  assert.equal(r.steps, 0);
});

// ---- advanceFrame ----
test('frame advances once per 1/fps seconds', () => {
  let f = 0, ft = 0;
  // 10 fps => 0.1s per frame
  ({ frame: f, frameTime: ft } = advanceFrame(f, ft, 0.1, 10, 4));
  assert.equal(f, 1);
  assert.ok(Math.abs(ft) < 1e-9);
});

test('frame wraps at count', () => {
  let f = 3, ft = 0;
  ({ frame: f, frameTime: ft } = advanceFrame(f, ft, 0.1, 10, 4));
  assert.equal(f, 0); // 3 -> wrap to 0
});

test('multiple frames in one dt', () => {
  const r = advanceFrame(0, 0, 0.35, 10, 4); // 3.5 frame periods
  assert.equal(r.frame, 3);
  assert.ok(r.frameTime > 0 && r.frameTime < 0.1);
});

test('static when count<=1 or fps<=0', () => {
  assert.deepEqual(advanceFrame(0, 0, 1, 10, 1), { frame: 0, frameTime: 0 });
  assert.deepEqual(advanceFrame(2, 0.03, 0.1, 0, 4), { frame: 2, frameTime: 0.03 });
});

test('dt<=0 does not advance', () => {
  assert.deepEqual(advanceFrame(1, 0.02, 0, 10, 4), { frame: 1, frameTime: 0.02 });
});

// ---- runStepLoop ----
test('runStepLoop runs the expected number of steps', () => {
  let n = 0;
  const r = runStepLoop(0, 0.05, 1 / 60, { step: () => n++ });
  assert.equal(n, 3);
  assert.equal(r.steps, 3);
  assert.equal(r.errors, 0);
});

test('runStepLoop isolates a throwing step (does not abort)', () => {
  let n = 0;
  const r = runStepLoop(0, 0.05, 1 / 60, {
    step: () => { n++; throw new Error('boom'); },
  });
  assert.equal(n, 3, 'all steps attempted despite throwing');
  assert.equal(r.errors, 3, 'each throw counted');
});

test('runStepLoop isolates an after() throw', () => {
  const r = runStepLoop(0, 0.04, 1 / 60, { step: () => {}, after: () => { throw new Error('render'); } });
  assert.equal(r.errors, 1);
});

test('runStepLoop caps runaway steps', () => {
  let n = 0;
  const r = runStepLoop(0, 0.1, 1e-6, { step: () => n++ }, 0.1); // tiny step => huge count
  assert.equal(r.steps, 10000, 'capped at maxSteps');
  assert.equal(n, 10000);
  assert.equal(r.acc, 0, 'backlog dropped when capped');
});

test('runStepLoop after() runs once', () => {
  let after = 0;
  runStepLoop(0, 0.05, 1 / 60, { step: () => {}, after: () => after++ });
  assert.equal(after, 1);
});
