import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../dist/server/card-server.js';
import WebSocket from 'ws';

async function withServer(fn) {
  const { server, wss } = startServer(0);
  await new Promise((r) => server.on('listening', r));
  const port = server.address().port;
  try { await fn(port); } finally { wss.clients.forEach((c) => c.close()); server.close(); }
}
function connect(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  const msgs = []; const waiters = [];
  ws.on('message', (b) => { const m = JSON.parse(b.toString()); msgs.push(m); for (const w of waiters.splice(0)) w(m); });
  const next = (pred) => new Promise((res, rej) => {
    const found = msgs.find(pred); if (found) return res(found);
    const t = setTimeout(() => rej(new Error('timeout')), 3000);
    waiters.push((m) => { if (pred(m)) { clearTimeout(t); res(m); } });
  });
  return { ws, next, send: (o) => ws.send(JSON.stringify(o)), open: () => new Promise((r) => ws.on('open', r)) };
}

test('reconnect: a dropped client reclaims its seat with the token', async () => {
  await withServer(async (port) => {
    const a = connect(port); await a.open();
    a.send({ type: 'join', room: 'rc' });
    const ja = await a.next((m) => m.type === 'joined');
    assert.equal(ja.seat, 0);
    assert.ok(ja.token, 'server issued a reconnect token');
    a.ws.close();
    await new Promise((r) => setTimeout(r, 150));
    const a2 = connect(port); await a2.open();
    a2.send({ type: 'join', room: 'rc', token: ja.token });
    const j2 = await a2.next((m) => m.type === 'joined');
    assert.equal(j2.seat, 0, 'reclaimed the same seat');
    assert.equal(j2.reconnected, true, 'flagged as a reconnect');
    a2.ws.close();
  });
});

test('a fresh joiner takes the other seat while seat 0 stays reserved', async () => {
  await withServer(async (port) => {
    const a = connect(port); await a.open();
    a.send({ type: 'join', room: 'rc2' }); const ja = await a.next((m) => m.type === 'joined');
    assert.equal(ja.seat, 0);
    a.ws.close();
    await new Promise((r) => setTimeout(r, 120));
    const b = connect(port); await b.open();
    b.send({ type: 'join', room: 'rc2' }); const jb = await b.next((m) => m.type === 'joined');
    assert.equal(jb.seat, 1, 'newcomer took seat 1; seat 0 stays reserved');
    b.ws.close();
  });
});
