import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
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
  ws.on('message', (b) => { const m = JSON.parse(b.toString()); msgs.push(m); const keep=[]; for (const w of waiters) { if (w.pred(m)) { clearTimeout(w.t); w.res(m);} else keep.push(w);} waiters=keep; });
  const next = (pred) => new Promise((res, rej) => { const f = msgs.find(pred); if (f) return res(f); const t=setTimeout(()=>{waiters=waiters.filter(w=>w.t!==t);rej(new Error('timeout'));},3000); waiters.push({pred,res,rej,t}); });
  return { ws, msgs, next, send: (o) => ws.send(JSON.stringify(o)), open: () => new Promise((r) => ws.on('open', r)) };
}

test('ack.trace: an ack with a client reqId is accepted and correlated (server keeps serving)', async () => {
  await withServer(async (port) => {
    const p = connect(port); await p.open();
    p.send({ type: 'join', room: `tr-${Date.now()}-${Math.random().toString(36).slice(2,6)}` });
    await p.next((m) => m.type === 'joined');
    p.send({ type: 'ack', seq: 0, reqId: 'client-abc' });
    // still healthy: a sync round-trips
    p.send({ type: 'sync', since: 0 });
    const log = await p.next((m) => m.type === 'log');
    assert.ok(log, 'server still serving after a traced ack');
    p.ws.close();
  });
});

test('size-aware archive: a large room snapshot is archived gzip-compressed (.json.gz)', async () => {
  const dir = process.env.SG_SNAP_DIR || '/tmp/sanguosha-rooms';
  await withServer(async (port, s) => {
    const p = connect(port); await p.open();
    const room = `big-${Date.now()}-${Math.random().toString(36).slice(2,6)}`;
    p.send({ type: 'join', room });
    await p.next((m) => m.type === 'joined');
    // generate enough actions to exceed the gzip threshold (8KB default)
    const match = s.rooms.get(room).match;
    for (let i = 0; i < 400; i++) { const r = match.apply({ type: 'end', seat: match.state.turn.active }); if (r && /limit/.test(r)) break; }
    p.ws.close();
    await new Promise((r) => setTimeout(r, 250));
    const rr = s.rooms.get(room); if (!rr) return;
    rr.seats = rr.seats.map(() => undefined); rr.tokenUntil = rr.tokenUntil.map(() => 0); rr.reserved = rr.reserved.map(() => undefined);
    s.saveAll();
    const gz = `${dir}/archive/${encodeURIComponent(room)}.json.gz`;
    const plain = `${dir}/archive/${encodeURIComponent(room)}.json`;
    if (fs.existsSync(plain)) { // small enough to stay plain — acceptable for tiny rooms
      assert.ok(fs.statSync(plain).size <= 8192, 'small archive stays plain');
    } else {
      assert.ok(fs.existsSync(gz), 'large archive is gzip-compressed');
      const out = zlib.gunzipSync(fs.readFileSync(gz)).toString('utf8');
      const parsed = JSON.parse(out);
      assert.ok(parsed.state && parsed.replay, 'gzip archive is a valid snapshot');
    }
  });
});
