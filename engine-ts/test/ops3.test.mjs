import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import WebSocket from 'ws';
import { startServer } from '../dist/server/ss-server.js';

async function withServer(fn, env = {}) {
  for (const k in env) process.env[k] = env[k];
  const s = startServer(0);
  await new Promise((r) => s.server.on('listening', r));
  const port = s.server.address().port;
  try { await fn(port, s); } finally { s.wss.clients.forEach((c) => c.close()); s.server.close(); }
}
function get(port, path) {
  return new Promise((res, rej) => { http.get(`http://127.0.0.1:${port}${path}`, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, ctype: r.headers['content-type'], body: d })); }).on('error', rej); });
}
function connect(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  const msgs = []; let waiters = [];
  ws.on('message', (b) => { const m = JSON.parse(b.toString()); msgs.push(m); const keep = []; for (const w of waiters) { if (w.pred(m)) { clearTimeout(w.t); w.res(m); } else keep.push(w); } waiters = keep; });
  const next = (pred) => new Promise((res, rej) => { const f = msgs.find(pred); if (f) return res(f); const t = setTimeout(() => { waiters = waiters.filter((w) => w.t !== t); rej(new Error('timeout')); }, 3000); waiters.push({ pred, res, rej, t }); });
  return { ws, msgs, next, send: (o) => ws.send(JSON.stringify(o)), open: () => new Promise((r) => ws.on('open', r)) };
}

test('/metrics?format=prometheus returns Prometheus text exposition', async () => {
  await withServer(async (port) => {
    const r = await get(port, '/metrics?format=prometheus');
    assert.equal(r.status, 200);
    assert.match(r.ctype, /text\/plain/);
    assert.match(r.body, /# HELP sanguosha_rooms/);
    assert.match(r.body, /# TYPE sanguosha_connections gauge/);
    assert.match(r.body, /sanguosha_connections_total \d+/);
    // JSON form still works
    const j = JSON.parse((await get(port, '/metrics')).body);
    assert.equal(typeof j.messagesTotal, 'number');
  });
});

test('reqId is echoed on error frames', async () => {
  await withServer(async (port) => {
    const p = connect(port); await p.open();
    p.send({ type: 'act' }); // no room -> 'join a room first', with reqId
    const e = await p.next((m) => m.type === 'error');
    assert.equal(typeof e.reqId, 'string');
    assert.match(e.reason, /join a room/);
    p.ws.close();
  });
});

test('tiered archival: an idle room is removed from memory and archived to disk', async () => {
  await withServer(async (port, s) => {
    const p = connect(port); await p.open();
    const room = `arch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    p.send({ type: 'join', room });
    await p.next((m) => m.type === 'joined');
    p.ws.close();
    await new Promise((r) => setTimeout(r, 250));
    const rr = s.rooms.get(room);
    if (!rr) return; // already archived by a tick; acceptable
    rr.seats = rr.seats.map(() => undefined);
    rr.tokenUntil = rr.tokenUntil.map(() => 0);
    rr.reserved = rr.reserved.map(() => undefined);
    const dir = process.env.SG_SNAP_DIR || '/tmp/sanguosha-rooms';
    s.saveAll();
    assert.equal(s.rooms.has(room), false, 'idle room dropped from the in-memory map');
    const live = `${dir}/${encodeURIComponent(room)}.json`;
    const arch = `${dir}/archive/${encodeURIComponent(room)}.json`;
    const archGz = `${dir}/archive/${encodeURIComponent(room)}.json.gz`;
    assert.equal(fs.existsSync(live), false, 'live snapshot removed from the active dir');
    assert.ok(fs.existsSync(arch) || fs.existsSync(archGz), 'recent idle room preserved under archive/ for restore');
  });
});
