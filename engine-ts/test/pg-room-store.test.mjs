import test from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from 'pg-mem';
import { PgRoomStore, SqliteRoomStore, roomDb } from '../dist/room-store.js';

// A pg.Pool-compatible adapter over pg-mem (an in-memory Postgres) so the SAME store semantics are verified
// against Postgres dialect SQL without needing a Postgres server. With a real cluster set PG_URL and the
// same tests run against it (see the conditional block at the bottom).
function makePgPool() {
  const mem = newDb();
  const { Pool } = mem.adapters.createPg();
  return new Pool();
}

test('P5: PgRoomStore save/load/remove/list/upsert (Postgres SQL)', async () => {
  const pool = makePgPool();
  const s = new PgRoomStore(pool);
  const rec = { v: 1, name: 'p1', game: 'uno', seed: 5, seats: 2, seq: 3, log: [{ seat: 0, msg: { type: 'draw' } }], tokens: ['t0', null], reserved: [null, null], lastActive: 1000, createdAt: 1000, stateDigest: 'ab' };
  await s.save(rec);
  assert.deepEqual(await s.load('p1'), rec);
  assert.deepEqual(await s.list(), ['p1']);
  await s.save({ ...rec, seq: 4, log: [...rec.log, { seat: 1, msg: { type: 'draw' } }] });
  assert.equal((await s.load('p1')).seq, 4);
  assert.equal((await s.load('p1')).log.length, 2);
  await s.remove('p1');
  assert.equal(await s.load('p1'), undefined);
  await s.close();
});

test('P5: PgRoomStore lease — atomic single owner, renrew, expiry takeover (Postgres RETURNING)', async () => {
  let t = 1000;
  const pool = makePgPool();
  const s = new PgRoomStore(pool, () => t);
  assert.equal(await s.claim('room', 'nodeA', 100), true);
  assert.equal(await s.claim('room', 'nodeB', 100), false, 'nodeB blocked while nodeA holds it');
  assert.equal((await s.owner('room')).nodeId, 'nodeA');
  t = 1050; assert.equal(await s.claim('room', 'nodeA', 100), true, 'owner renews');
  t = 1200; assert.equal(await s.owner('room'), undefined, 'expired');
  assert.equal(await s.claim('room', 'nodeB', 100), true, 'nodeB takes over expired lease');
  await s.release('room', 'nodeA'); // non-owner no-op
  assert.equal((await s.owner('room')).nodeId, 'nodeB');
  await s.release('room', 'nodeB');
  assert.equal(await s.owner('room'), undefined);
  await s.close();
});

test('P5: roomDb() picks Pg for postgres:// DSN and SQLite otherwise', async () => {
  assert.ok(roomDb(':memory:') instanceof SqliteRoomStore);
  assert.ok(roomDb('/tmp/x.db') instanceof SqliteRoomStore);
  // a postgres:// DSN constructs a PgRoomStore; the pg Pool connects lazily on first query
  const s = roomDb('postgres://user:pass@127.0.0.1:1/none');
  assert.ok(s instanceof PgRoomStore);
  await s.close?.();
});

// With a real Postgres cluster (PG_URL=postgres://...) the same semantics are checked against it.
const PG_URL = process.env.PG_URL;
test('P5: PgRoomStore against a REAL Postgres cluster (PG_URL)', { skip: !PG_URL }, async () => {
  const s = roomDb(PG_URL);
  const rec = { v: 1, name: 'real-' + Date.now(), game: 'uno', seed: 1, seats: 2, seq: 0, log: [], tokens: [null, null], reserved: [null, null], lastActive: 1, createdAt: 1 };
  await s.save(rec);
  assert.equal((await s.load(rec.name)).name, rec.name);
  assert.equal(await s.claim(rec.name, 'A', 5000), true);
  assert.equal(await s.claim(rec.name, 'B', 5000), false);
  await s.release(rec.name, 'A');
  await s.remove(rec.name);
  await s.close?.();
});
