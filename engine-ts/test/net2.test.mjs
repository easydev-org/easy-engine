import test from 'node:test';
import assert from 'node:assert/strict';
import { NetClient } from '../dist/net.js';
import { encodeControl, encodeView } from '../dist/net-codec.js';

function mockWS() {
  const sock = {
    readyState: 0, sent: [], closed: false,
    onopen: null, onclose: null, onerror: null, onmessage: null,
    send(d) { sock.sent.push(d); },
    close() { sock.closed = true; sock.readyState = 3; sock.onclose && sock.onclose({}); },
    fireOpen() { sock.readyState = 1; sock.onopen && sock.onopen({}); },
    fireMessage(obj) { sock.onmessage && sock.onmessage({ data: typeof obj === 'string' ? new TextEncoder().encode(obj) : encodeControl(obj) }); },
    fireView(obj) { sock.onmessage && sock.onmessage({ data: encodeView(obj) }); },
    dropServer() { sock.readyState = 3; sock.onclose && sock.onclose({}); },
  };
  return sock;
}

/** Deterministic scheduler: records timers, only fires when the test calls runNext(). */
function fakeScheduler() {
  let seq = 1; const timers = new Map();
  return {
    delays: [],
    setTimeout(fn, ms) { const id = seq++; timers.set(id, fn); this.delays.push(ms); return id; },
    clearTimeout(id) { timers.delete(id); },
    runNext() { const [id, fn] = [...timers.entries()][0] || []; if (fn) { timers.delete(id); fn(); return true; } return false; },
    pending() { return timers.size; },
  };
}

test('frame validation: invalid state (validateState=false) is rejected, not applied', () => {
  const sock = mockWS();
  const errors = [];
  let applied = 0;
  const c = new NetClient('ws://x', { onState: () => applied++, onError: () => errors.push(1) }, () => sock,
    { validateState: (s) => typeof s.score === 'number' });
  c.connect(); sock.fireOpen();
  // missing score -> rejected
  assert.equal(c.handleMessage({ type: 'state', turn: 1 }), false);
  assert.equal(applied, 0);
  assert.equal(c.state, undefined);
  // valid -> applied
  assert.equal(c.handleMessage({ type: 'state', score: 3 }), true);
  assert.equal(applied, 1);
  assert.equal(c.state.score, 3);
  assert.ok(errors.length >= 1, 'invalid frame reported via onError');
});

test('malformed frames are rejected; unknown-but-typed frames are forwarded (not errors)', () => {
  const sock = mockWS();
  const errors = [];
  const seen = [];
  const c = new NetClient('ws://x', { onError: () => errors.push(1), onState: (m) => seen.push(m) }, () => sock, {});
  c.connect(); sock.fireOpen();
  sock.fireMessage('not json');           // malformed -> onError
  sock.fireMessage({ type: 'chat' });     // typed -> forwarded to onState, NOT an error
  assert.equal(errors.length, 1, 'only the malformed frame is an error');
  assert.equal(seen.length, 1, 'typed frames reach onState');
  assert.equal(c.state, undefined, 'non-state frames do not set authoritative state');
});

test('autoReconnect: exponential backoff delays grow and a new socket is created', () => {
  const socks = []; const sched = fakeScheduler();
  const factory = () => { const s = mockWS(); socks.push(s); return s; };
  const c = new NetClient('ws://x', {}, factory, { autoReconnect: true, baseBackoffMs: 500, maxBackoffMs: 8000 }, sched);
  c.connect();
  socks[0].fireOpen();
  assert.equal(c.open, true);

  // server drops -> schedules backoff 500 (attempt 0)
  socks[0].dropServer();
  assert.equal(sched.delays.at(-1), 500);
  assert.equal(c.reconnectAttempts, 1);
  sched.runNext(); // reconnect -> new socket
  assert.equal(socks.length, 2);
  socks[1].fireOpen();
  assert.equal(c.open, true);
  assert.equal(c.reconnectAttempts, 0, 'attempt counter resets on successful open');

  // drop again twice -> 500, then 1000 (grows as it fails without opening)
  socks[1].dropServer();
  assert.equal(sched.delays.at(-1), 500);
  sched.runNext(); // socks[2]
  socks[2].dropServer(); // failed to open before dropping again? it was opened? no fireOpen -> attempt grows
  // now attempt increments from the un-opened reconnect
  assert.ok(sched.delays.at(-1) >= 1000, `backoff grows (${sched.delays.at(-1)})`);
});

test('autoReconnect caps backoff at maxBackoffMs', () => {
  const socks = []; const sched = fakeScheduler();
  const factory = () => { const s = mockWS(); socks.push(s); return s; };
  const c = new NetClient('ws://x', {}, factory, { autoReconnect: true, baseBackoffMs: 1000, maxBackoffMs: 4000 }, sched);
  c.connect();
  // repeatedly drop without opening to force growing attempts
  for (let i = 0; i < 8; i++) { socks[socks.length - 1].dropServer(); if (!sched.runNext()) break; }
  assert.ok(sched.delays.every((d) => d <= 4000), `all delays <= cap (${JSON.stringify(sched.delays)})`);
});

test('close() disables auto-reconnect', () => {
  const socks = []; const sched = fakeScheduler();
  const c = new NetClient('ws://x', {}, () => { const s = mockWS(); socks.push(s); return s; }, { autoReconnect: true }, sched);
  c.connect(); socks[0].fireOpen();
  c.close();
  assert.equal(sched.pending(), 0, 'no retry scheduled after intentional close');
});
