import test from 'node:test';
import assert from 'node:assert/strict';
import { NetClient } from '../dist/net.js';

/** A scriptable mock WebSocket that lets the test drive open/close/message/error. */
function mockWS() {
  const sock = {
    readyState: 0,
    sent: [],
    closed: false,
    onopen: null, onclose: null, onerror: null, onmessage: null,
    send(d) { sock.sent.push(d); },
    close() { sock.closed = true; sock.readyState = 3; sock.onclose && sock.onclose({}); },
    // test drivers
    fireOpen() { sock.readyState = 1; sock.onopen && sock.onopen({}); },
    fireMessage(obj) { sock.onmessage && sock.onmessage({ data: JSON.stringify(obj) }); },
    fireError(e) { sock.onerror && sock.onerror(e); },
  };
  return sock;
}

test('onOpen fires and open becomes true after the socket opens', () => {
  const sock = mockWS();
  let opened = 0;
  const c = new NetClient('ws://x', { onOpen: () => opened++ }, () => sock);
  c.connect();
  assert.equal(c.open, false, 'not open before the socket opens');
  sock.fireOpen();
  assert.equal(c.open, true);
  assert.equal(opened, 1);
});

test('onClose fires and open becomes false when the server closes', () => {
  const sock = mockWS();
  let closed = 0;
  const c = new NetClient('ws://x', { onClose: () => closed++ }, () => sock);
  c.connect(); sock.fireOpen();
  assert.equal(c.open, true);
  sock.close(); // server closes -> onclose
  assert.equal(c.open, false);
  assert.equal(closed, 1);
});

test('send() returns false before open and true once open; frames are JSON', () => {
  const sock = mockWS();
  const c = new NetClient('ws://x', {}, () => sock);
  c.connect();
  assert.equal(c.send({ type: 'play' }), false, 'send before open returns false');
  sock.fireOpen();
  assert.equal(c.send({ type: 'play', card: 'Fireball' }), true);
  assert.deepEqual(JSON.parse(sock.sent[0]), { type: 'play', card: 'Fireball' });
});

test('send() returns false after the socket closes', () => {
  const sock = mockWS();
  const c = new NetClient('ws://x', {}, () => sock);
  c.connect(); sock.fireOpen();
  sock.close();
  assert.equal(c.send({ type: 'play' }), false, 'send after close returns false');
});

test('state frames set authoritative state; other typed frames reach onState but do not overwrite it', () => {
  const sock = mockWS();
  const seen = [];
  const c = new NetClient('ws://x', { onState: (s) => seen.push(s) }, () => sock);
  c.connect(); sock.fireOpen();
  sock.fireMessage({ type: 'state', score: 3, board: [{ id: 1 }] });
  sock.fireMessage({ type: 'delta', seq: 1, action: { type: 'end' } }); // forwarded, NOT applied to .state
  sock.fireMessage({ type: 'state', score: 4, board: [] });
  // two states + one delta all reach onState; only states update c.state
  assert.equal(seen.length, 3);
  assert.equal(c.state.score, 4, 'delta did not overwrite authoritative state');
  assert.equal(seen[1].type, 'delta', 'the delta frame was delivered');
});

test('malformed frames do not throw', () => {
  const sock = mockWS();
  const c = new NetClient('ws://x', {}, () => sock);
  c.connect(); sock.fireOpen();
  assert.doesNotThrow(() => sock.onmessage({ data: 'not json' }));
});

test('reconnect: a fresh connect re-establishes and re-applies authoritative state', () => {
  const socks = [];
  const factory = () => { const s = mockWS(); socks.push(s); return s; };
  const applied = [];
  const c = new NetClient('ws://x', { onState: (s) => applied.push(s) }, factory);

  c.connect();
  socks[0].fireOpen();
  socks[0].fireMessage({ type: 'state', turn: 1, score: 0 });
  assert.equal(c.state.turn, 1);

  // server drops the connection
  socks[0].close();
  assert.equal(c.open, false);

  // reconnect: connect() again creates a new socket; the server pushes current authoritative state
  c.connect();
  assert.equal(socks.length, 2, 'a new socket was created on reconnect');
  socks[1].fireOpen();
  assert.equal(c.open, true);
  socks[1].fireMessage({ type: 'state', turn: 5, score: 2 });
  assert.equal(c.state.turn, 5, 'reconnected client re-applies the authoritative state');
  assert.equal(applied.length, 2);
  assert.equal(applied[1].turn, 5);
});

test('factory throw invokes onError and does not open', () => {
  let errored = 0;
  const c = new NetClient('ws://x', { onError: () => errored++ }, () => { throw new Error('no ws'); });
  c.connect();
  assert.equal(errored, 1);
  assert.equal(c.open, false);
});
