import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startServer } from '../dist/server/ss-server.js';

// Real WebSocket test of spectator mode against the actual 三国杀 server.
async function withServer(fn) {
  const { server, wss } = startServer(0);
  await new Promise((r) => server.on('listening', r));
  const port = server.address().port;
  try { await fn(port); } finally { wss.clients.forEach((c) => c.close()); server.close(); }
}
function connect(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  const msgs = [];
  let waiters = []; // { pred, res, rej, t }
  ws.on('message', (b) => {
    const m = JSON.parse(b.toString()); msgs.push(m);
    const keep = [];
    for (const w of waiters) {
      if (w.pred(m)) { clearTimeout(w.t); w.res(m); } else keep.push(w);
    }
    waiters = keep;
  });
  const next = (pred) => new Promise((res, rej) => {
    const found = msgs.find(pred); if (found) return res(found);
    const t = setTimeout(() => { waiters = waiters.filter((w) => w.t !== t); rej(new Error('timeout')); }, 3000);
    waiters.push({ pred, res, rej, t });
  });
  return { ws, msgs, next, send: (o) => ws.send(JSON.stringify(o)), open: () => new Promise((r) => ws.on('open', r)) };
}

test('spectator joins without taking a seat and sees NO private hands', async () => {
  await withServer(async (port) => {
    const p = connect(port), spec = connect(port);
    await Promise.all([p.open(), spec.open()]);
    p.send({ type: 'join', room: `s1-${Date.now()}-${Math.random().toString(36).slice(2,7)}` });
    await p.next((m) => m.type === 'joined');

    spec.send({ type: 'spectate', room: `s1-${Date.now()}-${Math.random().toString(36).slice(2,7)}` });
    const js = await spec.next((m) => m.type === 'joined');
    assert.equal(js.spectator, true, 'joined as a spectator');
    const v = await spec.next((m) => m.type === 'state');
    assert.equal(v.spectator, true);
    assert.ok(v.players.every((q) => q.hand.length === 0), 'all hands masked for the spectator');
    assert.ok(v.players.every((q) => q.handCount >= 0), 'hand counts still visible');

    // the player still sees its own hand (spectator did not consume its seat)
    const pv = await p.next((m) => m.type === 'state');
    assert.ok(pv.players[0].hand.length > 0, 'player keeps its seat + own hand');

    p.ws.close(); spec.ws.close();
  });
});

test('spectator cannot act: the server rejects its actions', async () => {
  await withServer(async (port) => {
    const spec = connect(port);
    await spec.open();
    spec.send({ type: 'spectate', room: `s2-${Date.now()}-${Math.random().toString(36).slice(2,7)}` });
    await spec.next((m) => m.type === 'joined');
    spec.send({ type: 'act', action: { type: 'sg:equip', actor: 1 } });
    const err = await spec.next((m) => m.type === 'error');
    assert.match(err.reason, /spectator/i);
    spec.ws.close();
  });
});

test('spectator view updates as the game advances', async () => {
  await withServer(async (port) => {
    const p = connect(port), spec = connect(port);
    await Promise.all([p.open(), spec.open()]);
    const room = `s3-${Date.now()}-${Math.random().toString(36).slice(2,7)}`;
    p.send({ type: 'join', room });
    await p.next((m) => m.type === 'joined');
    spec.send({ type: 'spectate', room });
    const first = await spec.next((m) => m.type === 'state');
    const turn0 = first.turn.active;
    // drain any already-buffered states so we observe the NEXT one after ending
    spec.msgs.length = 0;
    // player 0 ends its turn -> the spectator gets a new state with a different active seat
    p.send({ type: 'end' });
    const advanced = await spec.next((m) => m.type === 'state' && m.turn.active !== turn0);
    assert.notEqual(advanced.turn.active, turn0, 'spectator saw the turn advance');
    assert.ok(advanced.players.every((q) => q.hand.length === 0), 'still masked after update');
    p.ws.close(); spec.ws.close();
  });
});
