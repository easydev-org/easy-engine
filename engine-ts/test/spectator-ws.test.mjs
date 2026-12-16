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


test('join delivers an immediate state snapshot (no need to wait for a move)', async () => {
  await withServer(async (port) => {
    const p = connect(port);
    await p.open();
    const room = `imm-${Date.now()}-${Math.random().toString(36).slice(2,6)}`;
    p.send({ type: 'join', room });
    // joined + an immediate state frame should both arrive without any action
    const j = await p.next((m) => m.type === 'joined');
    assert.equal(typeof j.seq, 'number', 'joined carries a seq');
    const st = await p.next((m) => m.type === 'state');
    assert.equal(typeof st.seq, 'number', 'state carries a seq');
    assert.ok(st.turn, 'immediate snapshot has game state');
    p.ws.close();
  });
});

test('sync returns the authoritative replay log so a client can rebuild locally', async () => {
  await withServer(async (port) => {
    const p = connect(port);
    await p.open();
    const room = `log-${Date.now()}-${Math.random().toString(36).slice(2,6)}`;
    p.send({ type: 'join', room });
    await p.next((m) => m.type === 'joined');
    // make one move so the log is non-empty
    p.send({ type: 'end' });
    await p.next((m) => m.type === 'state' && m.turn.active !== 0).catch(() => {});
    p.send({ type: 'sync' });
    const log = await p.next((m) => m.type === 'log');
    assert.equal(log.kind, 'sanguosha-replay');
    assert.ok(Array.isArray(log.actions));
    assert.ok(log.actions.length >= 1, 'sync returned the recorded actions');
    p.ws.close();
  });
});

test('broadcast includes a delta frame (accepted action + seq) after each move', async () => {
  await withServer(async (port) => {
    const p = connect(port);
    await p.open();
    const room = `delta-${Date.now()}-${Math.random().toString(36).slice(2,6)}`;
    p.send({ type: 'join', room });
    await p.next((m) => m.type === 'joined');
    p.send({ type: 'end' });
    const d = await p.next((m) => m.type === 'delta');
    assert.equal(d.seat, 0);
    assert.deepEqual(d.action, { type: 'end' });
    assert.equal(typeof d.seq, 'number');
    p.ws.close();
  });
});

test('reconnect: reserve on drop, reclaim the SAME seat with the token, and get an immediate snapshot', async () => {
  await withServer(async (port) => {
    const a = connect(port);
    await a.open();
    const room = `recon-${Date.now()}-${Math.random().toString(36).slice(2,6)}`;
    a.send({ type: 'join', room });
    const ja = await a.next((m) => m.type === 'joined');
    const token = ja.token;
    assert.ok(token, 'server issued a token');
    a.ws.close();
    await new Promise((r) => setTimeout(r, 120)); // let the close handler reserve the seat

    const b = connect(port);
    await b.open();
    b.send({ type: 'join', room, token });
    const jb = await b.next((m) => m.type === 'joined');
    assert.equal(jb.reconnected, true, 'reconnected with the same token');
    assert.equal(jb.seat, ja.seat, 'reclaimed the SAME seat');
    // an immediate snapshot follows the reconnect
    const st = await b.next((m) => m.type === 'state');
    assert.ok(st.turn, 'got state right after reconnect');
    b.ws.close();
  });
});


test('sync?since=N returns only the tail actions (incremental catch-up)', async () => {
  await withServer(async (port) => {
    const p = connect(port);
    await p.open();
    const room = `since-${Date.now()}-${Math.random().toString(36).slice(2,6)}`;
    p.send({ type: 'join', room });
    await p.next((m) => m.type === 'joined');
    p.send({ type: 'end' });                     // seq -> 1
    await p.next((m) => m.type === 'delta');
    p.send({ type: 'end' });                     // rejected (not seat 0 now) but harmless
    // request the tail from since=0 -> all actions; since=1 -> those after the first
    p.send({ type: 'sync', since: 0 });
    const all = await p.next((m) => m.type === 'log' && m.since === 0);
    assert.ok(all.actions.length >= 1, 'since=0 returns the full action list');
    p.send({ type: 'sync', since: 1 });
    const tail = await p.next((m) => m.type === 'log' && m.since === 1);
    assert.equal(tail.actions.length, all.actions.length - 1, 'since=N drops the first N actions');
    p.ws.close();
  });
});

test('seat token persists to the room file and reclaims the seat after a REAL server restart', async () => {
  const { spawn } = await import('node:child_process');
  const dir = `/tmp/sg-persist-${Date.now()}`;
  const room = `persist-${Date.now()}`;
  const startProc = async () => {
    const port = 30000 + Math.floor(Math.random() * 9000);
    const proc = spawn(process.execPath, ['dist/server/ss-server.js'], { env: { ...process.env, PORT: String(port), SG_SNAP_DIR: dir, SG_SNAP_MS: '60000' }, stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise((res) => { proc.stdout.on('data', (d) => { if (d.toString().includes('sanguosha server on')) res(undefined); }); setTimeout(res, 3000); });
    return { proc, port };
  };
  const p1 = await startProc();
  const a = connect(p1.port); await a.open();
  a.send({ type: 'join', room });
  const ja = await a.next((m) => m.type === 'joined');
  const token = ja.token;
  assert.ok(token);
  // force a snapshot write, then kill the server (real process restart)
  a.send({ type: 'end' });
  await new Promise((r) => setTimeout(r, 200));
  p1.proc.kill();
  await new Promise((r) => setTimeout(r, 400));

  const p2 = await startProc();
  const b = connect(p2.port); await b.open();
  b.send({ type: 'join', room, token });
  const jb = await b.next((m) => m.type === 'joined');
  assert.equal(jb.reconnected, true, 'reclaimed the seat with the persisted token after a real restart');
  assert.equal(jb.seat, ja.seat);
  b.ws.close();
  p2.proc.kill();
});
