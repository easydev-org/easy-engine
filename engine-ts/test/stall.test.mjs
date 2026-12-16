import test from 'node:test';
import assert from 'node:assert/strict';
import { NetClient } from '../dist/net.js';

// Deterministic fake scheduler so the stall watchdog + reconnect are testable without real time.
function fakeScheduler() {
  let now = 0; let id = 0; const timers = new Map();
  return {
    setTimeout(fn, ms) { const t = ++id; timers.set(t, { fn, at: now + ms }); return t; },
    clearTimeout(t) { timers.delete(t); },
    advance(ms) { const end = now + ms; for (;;) { let next; for (const [t, v] of timers) if (v.at <= end && (!next || v.at < next.v.at)) next = { t, v }; if (!next) break; timers.delete(next.t); now = next.v.at; next.v.fn(); } now = end; },
    get now() { return now; },
  };
}
function mockWS() {
  return {
    readyState: 1, sent: [],
    send(d) { this.sent.push(d); }, close() { this.onclose && this.onclose({}); },
    onopen: null, onclose: null, onerror: null, onmessage: null,
    fireOpen() { this.onopen && this.onopen({}); },
    fireMessage(o) { this.onmessage && this.onmessage({ data: JSON.stringify(o) }); },
  };
}

test('stall watchdog: no frames for stallTimeoutMs closes the socket and reconnects', () => {
  const sched = fakeScheduler();
  const socks = [];
  const factory = () => { const s = mockWS(); socks.push(s); return s; };
  let closes = 0;
  const c = new NetClient('ws://x', { onClose: () => closes++ }, factory, { autoReconnect: true, stallTimeoutMs: 1000, baseBackoffMs: 10 }, sched);
  c.connect(); socks[0].fireOpen();
  // a frame keeps it alive
  sched.advance(600); socks[0].fireMessage({ type: 'state', n: 1 });
  sched.advance(600); // window restarts because a frame arrived; still alive
  assert.equal(closes, 0, 'frames keep the link alive');
  // now go quiet for a full window with no frame
  sched.advance(1000);
  assert.ok(closes >= 1, 'the dead link was closed');
  sched.advance(20); // let the backoff fire
  assert.equal(socks.length, 2, 'a reconnect socket was created');
});

test('stall watchdog is off when stallTimeoutMs is not set', () => {
  const sched = fakeScheduler();
  const socks = []; const factory = () => { const s = mockWS(); socks.push(s); return s; };
  let closes = 0;
  const c = new NetClient('ws://x', { onClose: () => closes++ }, factory, { autoReconnect: true }, sched);
  c.connect(); socks[0].fireOpen();
  sched.advance(100000);
  assert.equal(closes, 0, 'no watchdog without stallTimeoutMs');
  assert.equal(socks.length, 1);
});
