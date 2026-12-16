import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import WebSocket from 'ws';
import { startServer } from '../dist/server/ss-server.js';

async function withServer(fn) {
  const s = startServer(0);
  await new Promise((r) => s.server.on('listening', r));
  const port = s.server.address().port;
  try { await fn(port, s); } finally { s.wss.clients.forEach((c) => c.close()); s.server.close(); }
}
function connect(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  const msgs = []; let waiters = [];
  ws.on('message', (b) => { const m = JSON.parse(b.toString()); msgs.push(m); const keep = []; for (const w of waiters) { if (w.pred(m)) { clearTimeout(w.t); w.res(m); } else keep.push(w); } waiters = keep; });
  const next = (pred) => new Promise((res, rej) => { const f = msgs.find(pred); if (f) return res(f); const t = setTimeout(() => { waiters = waiters.filter((w) => w.t !== t); rej(new Error('timeout')); }, 3000); waiters.push({ pred, res, rej, t }); });
  return { ws, msgs, next, send: (o) => ws.send(JSON.stringify(o)), open: () => new Promise((r) => ws.on('open', r)) };
}
function get(port, path) {
  return new Promise((res, rej) => {
    http.get(`http://127.0.0.1:${port}${path}`, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, body: d })); }).on('error', rej);
  });
}

test('/health reports ok + uptime + connection count', async () => {
  await withServer(async (port) => {
    const r = await get(port, '/health');
    assert.equal(r.status, 200);
    const j = JSON.parse(r.body);
    assert.equal(j.ok, true);
    assert.equal(typeof j.uptimeMs, 'number');
    assert.equal(typeof j.rooms, 'number');
    assert.equal(typeof j.connections, 'number');
  });
});

test('/metrics aggregates rooms, seated players, spectators, actions', async () => {
  await withServer(async (port) => {
    const p = connect(port); await p.open();
    const room = `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    p.send({ type: 'join', room });
    await p.next((m) => m.type === 'joined');
    p.send({ type: 'end' });
    await p.next((m) => m.type === 'state' && m.turn && m.seq >= 1);
    const sp = connect(port); await sp.open();
    sp.send({ type: 'spectate', room });
    await sp.next((m) => m.type === 'joined');
    const r = await get(port, '/metrics');
    const j = JSON.parse(r.body);
    assert.ok(j.rooms >= 1, 'at least one room');
    assert.ok(j.seatedPlayers >= 1, 'a seated player');
    assert.ok(j.spectators >= 1, 'a spectator');
    assert.ok(j.totalActions >= 1, 'recorded actions');
    p.ws.close(); sp.ws.close();
  });
});

test('ack-driven resend: a delta client 2+ behind is sent the missing tail proactively', async () => {
  await withServer(async (port, s) => {
    const p = connect(port), d = connect(port);
    await Promise.all([p.open(), d.open()]);
    const room = `rs-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    p.send({ type: 'join', room });
    await p.next((m) => m.type === 'joined');
    d.send({ type: 'join', room });
    await d.next((m) => m.type === 'joined');
    // join seats 1..3 so turns can advance several times (only seat 0 has a live socket, but the others
    // exist as seats); end-turn from the ACTIVE seat via server-side apply to bump seq.
    const match = s.rooms.get(room).match;
    // advance twice (seq -> 2) while the delta client claims it has applied only seq 0
    d.send({ type: 'ack', seq: 0 });
    match.apply({ type: 'end', seat: 0 });
    match.apply({ type: 'end', seat: 1 });
    assert.ok(match.seq >= 2, 'game advanced to seq >= 2');
    // now the proactive resend should send the tail from ack+1
    d.msgs.length = 0;
    s.resendLagging(s.rooms.get(room));
    const log = await d.next((m) => m.type === 'log');
    assert.equal(log.since, 1, 'resend sends the tail after the last ack');
    assert.ok(log.actions.length >= 1, 'the missing actions are included');
    d.ws.close(); p.ws.close();
  });
});

test('multi-room load: 8 concurrent rooms stay isolated and correct', async () => {
  await withServer(async (port) => {
    const N = 8;
    const clients = [];
    const rooms = [];
    for (let i = 0; i < N; i++) {
      const c = connect(port); await c.open();
      const room = `load-${i}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      c.send({ type: 'join', room });
      const j = await c.next((m) => m.type === 'joined');
      assert.equal(j.seat, 0, `room ${i}: joined as seat 0`);
      clients.push(c); rooms.push(room);
    }
    // each room: end turn once
    for (const c of clients) c.send({ type: 'end' });
    // each should see seq 1 and turn advanced, independently
    for (let i = 0; i < N; i++) {
      const st = await clients[i].next((m) => m.type === 'state' && m.seq === 1);
      assert.equal(st.turn.active, 1, `room ${i}: advanced independently`);
    }
    const m = JSON.parse((await get(port, '/metrics')).body);
    assert.ok(m.rooms >= N, `all ${N} rooms present (${m.rooms})`);
    for (const c of clients) c.ws.close();
  });
});
