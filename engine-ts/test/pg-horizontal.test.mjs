import test from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from 'pg-mem';
import { createGamesServer } from '../dist/server/games-server.js';
import { PgRoomStore } from '../dist/room-store.js';
import { registerWasmPacks } from '../dist/cardengine/games/wasm-registry.js';
import { connect } from './_wire.mjs';

// End-to-end: two independent server nodes sharing ONE Postgres (pg-mem in-memory Postgres) via PgRoomStore.
// Proves a room hosted on node A is rebuilt on node B from the Postgres room record (create + replay) with
// the same seat token — i.e. a server with a Postgres cluster can scale horizontally with this store.
const PACKS = new URL('../../wasm-poc/wasm-packs', import.meta.url).pathname;
process.env.GAMES_PACK_DIR = PACKS;
process.env.RATE_LIMIT = '0';
await registerWasmPacks(PACKS);

test('P5: two nodes sharing Postgres (PgRoomStore) — room is rebuilt on the other node', async () => {
  const mem = newDb();
  const { Pool } = mem.adapters.createPg();
  const pool = new Pool();
  const storeA = new PgRoomStore(pool);
  const storeB = new PgRoomStore(pool);
  const A = createGamesServer(0, { store: storeA, nodeId: 'pg-A', leaseTtlMs: 5000 });
  const B = createGamesServer(0, { store: storeB, nodeId: 'pg-B', leaseTtlMs: 5000 });
  await Promise.all([A.ready, B.ready]);
  const pa = A.server.address().port, pb = B.server.address().port;
  try {
    // node A: open blackjack room + play (stand -> over)
    const c1 = connect(pa); await c1.open();
    c1.send({ type: 'join', room: 'pg-room', game: 'blackjack', seats: 1, seed: 3 });
    const j = await c1.next((m) => m.type === 'joined');
    await c1.next((m) => m.type === 'state');
    c1.intent({ type: 'stand' });
    const over = await c1.next((m) => m.type === 'state' && m.over != null);
    assert.ok(over.over != null, 'resolved on node A');
    // while A is alive and holds the lease, B cannot steal the room
    {
      const cS = connect(pb); await cS.open();
      cS.send({ type: 'join', room: 'pg-room', game: 'blackjack', seats: 1 });
      const err = await cS.next((m) => m.type === 'error');
      assert.match(err.reason, /hosted elsewhere/);
      assert.equal(err.owner, 'pg-A');
      cS.ws.close();
    }
    c1.ws.close();
    await A.close(); // releases the lease (store.close)
    // A's lease lingers until leaseTtlMs; release it explicitly to simulate a clean shutdown
    await storeA.release('pg-room', 'pg-A');

    // node B: joins the same room from the shared Postgres record
    const c2 = connect(pb); await c2.open();
    c2.send({ type: 'join', room: 'pg-room', game: 'blackjack', seats: 1, token: j.token });
    const jb = await c2.next((m) => m.type === 'joined');
    assert.equal(jb.reconnected, true, 'reconnected on node B with the same token');
    assert.equal(jb.seat, 0);
    const vb = await c2.next((m) => m.type === 'state');
    assert.ok(vb.over != null, 'node B rebuilt the finished game from Postgres (create + replay)');
    assert.deepEqual(vb.seats.map((s) => s.handCount), over.seats.map((s) => s.handCount), 'same hands');
    c2.send({ type: 'verify' });
    const ver = await c2.next((m) => m.type === 'verify');
    assert.equal(ver.ok, true, 'replay verification matches');
    c2.ws.close();
  } finally {
    await A.close(); await B.close();
  }
});
