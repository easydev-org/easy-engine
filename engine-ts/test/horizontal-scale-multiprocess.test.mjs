// Multi-process horizontal-scale test: two SEPARATE node processes share one SQLite room DB.
// Node A hosts a room; after A is killed (its lease expires), Node B rebuilds the room from the DB
// (create + replay) and continues with the same seat token — proving the SQLite store is the single
// source of truth across processes and a dead node's room can be taken over.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { connect } from './_wire.mjs';

const PACKS = new URL('../../wasm-poc/wasm-packs', import.meta.url).pathname;
const DB = path.join(mkdtempSync(path.join(tmpdir(), 'hs-mp-')), 'rooms.db');

const waitFor = async (fn, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 40)); } return false; };

function startNode(port, nodeId, leaseTtlMs = 300) {
  const proc = spawn(process.execPath, ['dist/server/games-server.js'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...process.env, PORT: String(port), GAMES_PACK_DIR: PACKS, ROOM_DB: DB, NODE_ID: nodeId, LEASE_TTL_MS: String(leaseTtlMs), RATE_LIMIT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const errs = []; proc.stderr.on('data', (d) => errs.push(d.toString()));
  const up = new Promise((resolve) => { proc.stdout.on('data', (d) => { if (d.toString().includes('games server on')) resolve(true); }); proc.on('exit', () => resolve(false)); });
  up.errs = errs; void errs;
  return { proc, up };
}

test('P5: two separate processes share the SQLite room DB; B takes over A\'s room after A dies', async () => {
  const basePort = 30000 + Math.floor(Math.random() * 20000);
  const A = startNode(basePort, 'node-A', 300);
  const B = startNode(basePort + 1, 'node-B', 300);
  assert.ok(await A.up, 'node A up: ' + A.up.errs.join('').slice(0,300));
  assert.ok(await B.up, 'node B up');
  try {
    // 1) node A: open room, play one intent (a blackjack stand -> over)
    const c1 = connect(basePort); await c1.open();
    c1.send({ type: 'join', room: 'mp-room', game: 'blackjack', seats: 1, seed: 7 });
    const joined = await c1.next((m) => m.type === 'joined');
    await c1.next((m) => m.type === 'state');
    c1.intent({ type: 'stand' });
    const over = await c1.next((m) => m.type === 'state' && m.over != null);
    assert.ok(over.over != null, 'round resolved on node A');

    // 2) node A dies hard (SIGKILL), its lease in the shared DB expires after 300ms
    A.proc.kill('SIGKILL');
    c1.ws.close();
    await new Promise((r) => setTimeout(r, 500));

    // 3) node B (separate process) takes over the room from the shared SQLite DB
    const c2 = connect(basePort + 1); await c2.open();
    c2.send({ type: 'join', room: 'mp-room', game: 'blackjack', seats: 1, token: joined.token });
    const jb = await c2.next((m) => m.type === 'joined');
    assert.equal(jb.reconnected, true, 'reconnected with the original token on node B');
    assert.equal(jb.seat, 0);
    const vb = await c2.next((m) => m.type === 'state');
    assert.ok(vb.over != null, "node B rebuilt the finished game from the DB record (replay)");
    assert.deepEqual(vb.seats.map((s) => s.handCount), over.seats.map((s) => s.handCount), 'same hand counts across processes');
    // 4) verify on node B: replaying the log reproduces the live view
    c2.send({ type: 'verify' });
    const ver = await c2.next((m) => m.type === 'verify');
    assert.equal(ver.ok, true, 'node B replay verification matches');
    c2.ws.close();
  } finally {
    try { A.proc.kill('SIGKILL'); } catch { /* */ }
    try { B.proc.kill('SIGKILL'); } catch { /* */ }
  }
  void waitFor;
});
