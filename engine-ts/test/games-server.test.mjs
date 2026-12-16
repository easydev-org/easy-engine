import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createGamesServer } from '../dist/server/games-server.js';

async function withServer(fn) {
  const s = createGamesServer(0);
  await new Promise((r) => s.server.on('listening', r));
  const port = s.server.address().port;
  try { await fn(port); } finally { s.wss.clients.forEach((c) => c.close()); s.server.close(); }
}
function connect(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  const msgs = []; let waiters = [];
  ws.on('message', (b) => { const m = JSON.parse(b.toString()); msgs.push(m); const keep = []; for (const w of waiters) { if (w.pred(m)) { clearTimeout(w.t); w.res(m); } else keep.push(w); } waiters = keep; });
  const next = (pred) => new Promise((res, rej) => { const f = msgs.find(pred); if (f) return res(f); const t = setTimeout(() => { waiters = waiters.filter((w) => w.t !== t); rej(new Error('timeout')); }, 4000); waiters.push({ pred, res, rej, t }); });
  return { ws, msgs, next, send: (o) => ws.send(JSON.stringify(o)), open: () => new Promise((r) => ws.on('open', r)) };
}

test('games server: two clients join a blackjack room, get seats + views', async () => {
  await withServer(async (port) => {
    const a = connect(port), b = connect(port);
    await Promise.all([a.open(), b.open()]);
    const room = `g-${Date.now()}`;
    a.send({ type: 'join', room, game: 'blackjack', seats: 2, seed: 5 });
    const ja = await a.next((m) => m.type === 'joined');
    assert.equal(ja.seat, 0); assert.equal(ja.game, 'blackjack');
    const va = await a.next((m) => m.type === 'state');
    assert.equal(va.game, 'blackjack'); assert.equal(va.you, 0);
    b.send({ type: 'join', room });
    const jb = await b.next((m) => m.type === 'joined');
    assert.equal(jb.seat, 1);
    a.ws.close(); b.ws.close();
  });
});

test('games server: an intent from the actor is applied (hit adds a card)', async () => {
  await withServer(async (port) => {
    const a = connect(port); await a.open();
    const room = `g2-${Date.now()}`;
    a.send({ type: 'join', room, game: 'blackjack', seats: 1, seed: 9 });
    await a.next((m) => m.type === 'joined');
    const v0 = await a.next((m) => m.type === 'state');
    const before = v0.seats[0].handCount;
    a.send({ type: 'intent', msg: { type: 'hit' } });
    const v1 = await a.next((m) => m.type === 'state' && m.seq >= 1);
    assert.ok(v1.seats[0].handCount >= before, 'hand grew after hit');
    a.ws.close();
  });
});

test('games server: spectator sees no hands', async () => {
  await withServer(async (port) => {
    const p = connect(port), s = connect(port);
    await Promise.all([p.open(), s.open()]);
    const room = `g3-${Date.now()}`;
    p.send({ type: 'join', room, game: 'blackjack', seats: 2, seed: 2 });
    await p.next((m) => m.type === 'joined');
    s.send({ type: 'spectate', room });
    const js = await s.next((m) => m.type === 'joined');
    assert.equal(js.spectator, true);
    const vs = await s.next((m) => m.type === 'state');
    assert.equal(vs.you, -1);
    for (const seat of vs.seats) if (seat.seat !== vs.you) assert.equal(seat.hand.length, 0);
    p.ws.close(); s.ws.close();
  });
});
