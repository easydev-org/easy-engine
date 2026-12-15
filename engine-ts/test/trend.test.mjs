import test from 'node:test';
import assert from 'node:assert/strict';
import { median, trailingWindow, trendBaseline, withinRegression } from '../dist/trend.js';

const s = (medianMs, p95Ms = medianMs * 2, t = '2026-01-01') => ({ t, medianMs, p95Ms, entities: 2000, frames: 600 });

test('median of odd/even/empty', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), 0);
});

test('median does not mutate input', () => {
  const a = [3, 1, 2];
  median(a);
  assert.deepEqual(a, [3, 1, 2]);
});

test('trailingWindow returns the last N in order', () => {
  const xs = [1, 2, 3, 4, 5];
  assert.deepEqual(trailingWindow(xs, 3), [3, 4, 5]);
  assert.deepEqual(trailingWindow(xs, 10), [1, 2, 3, 4, 5]);
  assert.deepEqual(trailingWindow(xs, 0), []);
});

test('trendBaseline excludes the current sample and uses prior history', () => {
  const hist = [s(0.10), s(0.12), s(0.11)];
  const cur = s(0.50); // a slow run should not raise its own baseline
  const r = trendBaseline(hist, cur, 10);
  assert.equal(r.windowSize, 3);
  assert.ok(Math.abs(r.baselineMedianMs - 0.11) < 1e-9); // median of [.10,.11,.12]
});

test('trendBaseline on empty history => zero window (first run)', () => {
  const r = trendBaseline([], s(0.2), 10);
  assert.equal(r.windowSize, 0);
  assert.equal(r.baselineMedianMs, 0);
});

test('trendBaseline honours the window size (most recent N)', () => {
  const hist = [s(99), s(99), s(99), s(0.10), s(0.12), s(0.11)];
  const r = trendBaseline(hist, s(0.2), 3);
  assert.equal(r.windowSize, 3);
  assert.ok(Math.abs(r.baselineMedianMs - 0.11) < 1e-9); // last 3 only
});

test('withinRegression passes under the factor, fails over', () => {
  const ok = withinRegression(0.20, 0.10, 2.5);
  assert.equal(ok.ok, true);
  assert.equal(ok.limit, 0.25);
  const fail = withinRegression(0.30, 0.10, 2.5);
  assert.equal(fail.ok, false);
});

test('withinRegression with zero baseline always passes (nothing to compare)', () => {
  assert.equal(withinRegression(999, 0, 2.5).ok, true);
});

test('a clear regression across a history is detected', () => {
  const hist = [s(0.10), s(0.11), s(0.10), s(0.12)];
  const base = trendBaseline(hist, s(0.5), 10);
  const check = withinRegression(0.5, base.baselineMedianMs, 2.5); // 0.5 vs ~0.11*2.5
  assert.equal(check.ok, false);
});
