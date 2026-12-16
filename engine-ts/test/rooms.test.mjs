import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import WebSocket from 'ws';
import { startServer } from '../dist/server/card-server.js';

// Spin up the real room server on an ephemeral port and talk to it over real WebSockets.
async function withServer(fn) {
  const { server, wss } = startServer(0);
  await new Promise((r) => server.on('listening', r));
  const port = server.address().port;
  try { await fn(port); } finally { wss.clients.forEach((c) => c.close()); server.close(); }
}

function connect(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  const msgs = [];
  const waiters = [];
  ws.on('message', (b) => { const m = JSON.parse(b.toString()); msgs.push(m); for (const w of waiters.splice(0)) w(m); });
  const next = (pred) => new Promise((res, rej) => {
    const found = msgs.find(pred); if (found) return res(found);
    const t = setTimeout(() => rej(new Error('timeout waiting for msg')), 3000);
    waiters.push((m) => { if (pred(m)) { clearTimeout(t); res(m); } else waiters.push(() => {}); });
  });
  return { ws, msgs, next, send: (o) => ws.send(JSON.stringify(o)), open: () => new Promise((r) => ws.on('open', r)) };
}

test('two clients join the same room -> pvp, each sees its own hand', async () => {
  await withServer(async (port) => {
    const a = connect(port), b = connect(port);
    await Promise.all([a.open(), b.open()]);
    a.send({ type: 'join', room: 'r1' });
    const ja = await a.next((m) => m.type === 'joined');
    assert.equal(ja.seat, 0); assert.equal(ja.players, 1);
    b.send({ type: 'join', room: 'r1' });
    const jb = await b.next((m) => m.type === 'joined');
    assert.equal(jb.seat, 1); assert.equal(jb.players, 2); assert.equal(jb.pvp, true);

    // seat A sees 4 cards in hand; the enemy (B) hand is hidden (count only)
    const sa = await a.next((m) => m.type === 'state' && m.player);
    assert.equal(sa.player.hand.length, 4);
    assert.equal(sa.enemy.hand.length, 0, 'opponent hand hidden');
    assert.equal(sa.enemy.handCount, 4);
    assert.equal(sa.turn, 'player', 'it is A\'s turn');
    // seat B sees it as the enemy side's turn
    const sb = await b.next((m) => m.type === 'state' && m.player);
    assert.equal(sb.turn, 'enemy', 'B sees A\'s turn as enemy');
    a.ws.close(); b.ws.close();
  });
});

test('room full: a third client is rejected', async () => {
  await withServer(async (port) => {
    const a = connect(port), b = connect(port), c = connect(port);
    await Promise.all([a.open(), b.open(), c.open()]);
    a.send({ type: 'join', room: 'r2' }); await a.next((m) => m.type === 'joined');
    b.send({ type: 'join', room: 'r2' }); await b.next((m) => m.type === 'joined');
    c.send({ type: 'join', room: 'r2' });
    const err = await c.next((m) => m.type === 'error');
    assert.match(err.reason, /full/);
    a.ws.close(); b.ws.close(); c.ws.close();
  });
});

test('pvp: seat A plays, then only seat B may act (turn alternates, no AI)', async () => {
  await withServer(async (port) => {
    const a = connect(port), b = connect(port);
    await Promise.all([a.open(), b.open()]);
    a.send({ type: 'join', room: 'r3' }); await a.next((m) => m.type === 'joined');
    b.send({ type: 'join', room: 'r3' }); await b.next((m) => m.type === 'joined');
    const sa = await a.next((m) => m.type === 'state' && m.player);
    assert.equal(sa.turn, 'player');
    // A ends its turn -> now it is B's turn
    a.send({ type: 'end' });
    const afterA = await b.next((m) => m.type === 'state' && m.turn === 'player');
    assert.ok(afterA, 'B now sees it as their turn');
    // A tries to act out of turn -> rejected
    a.send({ type: 'play', uid: sa.player.hand[0].uid });
    const err = await a.next((m) => m.type === 'error');
    assert.match(err.reason, /not your turn/);
    a.ws.close(); b.ws.close();
  });
});

test('different rooms are isolated', async () => {
  await withServer(async (port) => {
    const a = connect(port), b = connect(port);
    await Promise.all([a.open(), b.open()]);
    a.send({ type: 'join', room: 'x' });
    const ja = await a.next((m) => m.type === 'joined');
    b.send({ type: 'join', room: 'y' });
    const jb = await b.next((m) => m.type === 'joined');
    assert.equal(ja.players, 1, 'A alone in room x');
    assert.equal(jb.players, 1, 'B alone in room y');
    a.ws.close(); b.ws.close();
  });
});
