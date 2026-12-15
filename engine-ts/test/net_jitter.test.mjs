import test from 'node:test';
import assert from 'node:assert/strict';
import { NetClient } from '../dist/net.js';

function mockWS() {
  const sock = {
    readyState: 0, sent: [], closed: false,
    onopen: null, onclose: null, onerror: null, onmessage: null,
    send(d) { sock.sent.push(d); },
    close() { sock.closed = true; sock.readyState = 3; sock.onclose && sock.onclose({}); },
    fireOpen() { sock.readyState = 1; sock.onopen && sock.onopen({}); },
    dropServer() { sock.readyState = 3; sock.onclose && sock.onclose({}); },
  };
  return sock;
}

function fakeScheduler() {
  let seq = 1; const timers = new Map();
  return {
    delays: [],
    setTimeout(fn, ms) { const id = seq++; timers.set(id, fn); this.delays.push(ms); return id; },
    clearTimeout(id) { timers.delete(id); },
    runNext() { const [id, fn] = [...timers.entries()][0] || []; if (fn) { timers.delete(id); fn(); return true; } return false; },
  };
}

test('jitter=0 gives exact exponential delays (no randomisation)', () => {
  const socks = []; const sched = fakeScheduler();
  const factory = () => { const s = mockWS(); socks.push(s); return s; };
  const c = new NetClient('ws://x', {}, factory, { autoReconnect: true, baseBackoffMs: 500, jitter: 0, rng: () => 0.99 }, sched);
  c.connect(); socks[0].dropServer();
  assert.equal(sched.delays[0], 500);
});

test('jitter reduces the delay by up to jitter * delay (deterministic rng)', () => {
  const socks = []; const sched = fakeScheduler();
  const factory = () => { const s = mockWS(); socks.push(s); return s; };
  // jitter 0.5, rng returns 1 -> delay = 500 * (1 - 0.5*1) = 250 ; rng returns 0 -> 500
  let r = 1;
  const c = new NetClient('ws://x', {}, factory, { autoReconnect: true, baseBackoffMs: 500, jitter: 0.5, rng: () => r }, sched);
  c.connect(); socks[0].dropServer();
  assert.equal(sched.delays[0], 250, 'full jitter halves the delay');
  // next attempt: rng 0 -> no reduction => full delay for attempt 1 = 1000
  r = 0;
  sched.runNext(); socks[1].dropServer();
  assert.equal(sched.delays[1], 1000, 'no jitter reduction when rng=0');
});

test('jitter never produces a negative or zero delay and stays below base*2^attempt', () => {
  const socks = []; const sched = fakeScheduler();
  const factory = () => { const s = mockWS(); socks.push(s); return s; };
  const c = new NetClient('ws://x', {}, factory, { autoReconnect: true, baseBackoffMs: 1000, jitter: 1, rng: () => 0.999 }, sched);
  c.connect();
  for (let i = 0; i < 5; i++) { socks[socks.length - 1].dropServer(); if (!sched.runNext()) break; }
  for (const d of sched.delays) {
    assert.ok(d >= 0, `delay >= 0 (${d})`);
    assert.ok(d <= 1000 * Math.pow(2, 5), `delay bounded (${d})`);
  }
});

test('jitter does not break the backoff cap', () => {
  const socks = []; const sched = fakeScheduler();
  const factory = () => { const s = mockWS(); socks.push(s); return s; };
  const c = new NetClient('ws://x', {}, factory, { autoReconnect: true, baseBackoffMs: 4000, maxBackoffMs: 8000, jitter: 0.5, rng: () => 0 }, sched);
  c.connect();
  for (let i = 0; i < 6; i++) { socks[socks.length - 1].dropServer(); if (!sched.runNext()) break; }
  assert.ok(sched.delays.every((d) => d <= 8000), `all <= cap (${JSON.stringify(sched.delays)})`);
});
