import test from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter, AuditLog, digestLog } from '../dist/hardening.js';

test('P4: token bucket enforces burst then refills over time (deterministic clock)', () => {
  let t = 0; const rl = new RateLimiter(3, 1, () => t); // 3 burst, 1/sec
  assert.ok(rl.take()); assert.ok(rl.take()); assert.ok(rl.take());
  assert.equal(rl.take(), false, 'burst exhausted');
  t += 1000; assert.ok(rl.take(), 'one token after 1s');
  assert.equal(rl.take(), false, 'still empty');
  t += 5000; // 5s → capped at capacity 3
  assert.ok(rl.take()); assert.ok(rl.take()); assert.ok(rl.take());
  assert.equal(rl.take(), false);
});

test('P4: audit log records ok + rejected intents and computes rejection rate', () => {
  const log = new AuditLog(100, () => 1);
  log.record({ seq: 0, room: 'r', seat: 0, game: 'blackjack', msg: { type: 'stand' }, ok: true });
  log.record({ seq: 1, room: 'r', seat: 0, game: 'blackjack', msg: { type: 'hack' }, ok: false, reason: 'rejected(1)' });
  log.record({ seq: 1, room: 'r', seat: 1, game: 'blackjack', msg: { type: 'stand' }, ok: true });
  assert.equal(log.size(), 3);
  assert.equal(log.rejections().length, 1);
  assert.equal(log.rejectionRate(0), 0.5);
  assert.equal(log.rejectionRate(1), 0);
});

test('P4: audit log is capped (bounded memory)', () => {
  const log = new AuditLog(5, () => 1);
  for (let i = 0; i < 20; i++) log.record({ seq: i, room: 'r', seat: 0, game: 'x', msg: { i }, ok: true });
  assert.equal(log.size(), 5);
});

test('P4: digestLog is stable for the same log and changes when the log changes', () => {
  const a = [{ seat: 0, msg: { type: 'stand' } }];
  const b = [{ seat: 0, msg: { type: 'stand' } }];
  const c = [{ seat: 0, msg: { type: 'hit' } }];
  assert.equal(digestLog(a), digestLog(b));
  assert.notEqual(digestLog(a), digestLog(c));
});
