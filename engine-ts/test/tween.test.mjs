import test from 'node:test';
import assert from 'node:assert/strict';
import { Tweens } from '../dist/tween.js';
import { Ease } from '../dist/types.js';

test('tween animates to target over duration', () => {
  const tw = new Tweens();
  let v = 0;
  tw.to({ get: () => v, set: (x) => { v = x; }, to: 100, dur: 0.5, ease: Ease.linear });
  tw.update(0.25);
  assert.ok(Math.abs(v - 50) < 1, `halfway ~50 got ${v}`);
  tw.update(0.25);
  assert.ok(Math.abs(v - 100) < 1e-6, 'done at 100');
  assert.equal(tw.size, 0, 'job removed when done');
});

test('tween delay defers start', () => {
  const tw = new Tweens();
  let v = 0;
  tw.to({ get: () => v, set: (x) => { v = x; }, to: 10, dur: 0.1, delay: 0.2, ease: Ease.linear });
  tw.update(0.1);
  assert.equal(v, 0, 'still delayed');
  tw.update(0.2); // passes delay, may start
  tw.update(0.2);
  assert.ok(Math.abs(v - 10) < 1e-6, 'completed after delay');
});

test('onDone callback fires once', () => {
  const tw = new Tweens();
  let n = 0;
  tw.to({ get: () => 0, set: () => {}, to: 1, dur: 0.1, onDone: () => n++ });
  tw.update(0.2);
  tw.update(0.2);
  assert.equal(n, 1);
});

test('prop helper tweens an object field', () => {
  const tw = new Tweens();
  const o = { alpha: 1 };
  tw.prop(o, 'alpha', 0, 0.2, Ease.linear);
  tw.update(0.1);
  assert.ok(Math.abs(o.alpha - 0.5) < 0.05);
  tw.update(0.2);
  assert.ok(Math.abs(o.alpha) < 1e-6);
});

test('cancel stops a tween', () => {
  const tw = new Tweens();
  let v = 0;
  const h = tw.to({ get: () => v, set: (x) => { v = x; }, to: 100, dur: 1, ease: Ease.linear });
  tw.update(0.2);
  const mid = v;
  h.cancel();
  tw.update(0.5);
  assert.equal(v, mid, 'no further updates after cancel');
});
