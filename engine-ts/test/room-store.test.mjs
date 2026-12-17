import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SqliteRoomStore, roomDb, hashString, digestView } from '../dist/room-store.js';

test('P5: SqliteRoomStore (:memory:) save/load/remove/list', async () => {
  const s = new SqliteRoomStore(':memory:');
  const rec = { v: 1, name: 'r1', game: 'uno', seed: 5, seats: 2, seq: 3, log: [{ seat: 0, msg: { type: 'draw' } }], tokens: ['t0', null], reserved: [null, null], lastActive: 1000, createdAt: 1000, stateDigest: 'ab' };
  await s.save(rec);
  assert.deepEqual(await s.load('r1'), rec);
  assert.deepEqual(await s.list(), ['r1']);
  // a second save upserts
  await s.save({ ...rec, seq: 4, log: [...rec.log, { seat: 1, msg: { type: 'draw' } }] });
  assert.equal((await s.load('r1')).seq, 4);
  assert.equal((await s.load('r1')).log.length, 2);
  await s.remove('r1');
  assert.equal(await s.load('r1'), undefined);
  assert.deepEqual(await s.list(), []);
  s.close();
});

test('P5: SQL store lease — atomic one-owner-at-a-time, expires for takeover', async () => {
  let t = 1000;
  const s = new SqliteRoomStore(':memory:', () => t);
  assert.equal(await s.claim('room', 'nodeA', 100), true);
  assert.equal(await s.claim('room', 'nodeB', 100), false, 'nodeB cannot claim while nodeA holds it');
  assert.equal((await s.owner('room')).nodeId, 'nodeA');
  t = 1050;
  assert.equal(await s.claim('room', 'nodeA', 100), true, 'owner renews');
  t = 1200;
  assert.equal(await s.owner('room'), undefined, 'expired');
  assert.equal(await s.claim('room', 'nodeB', 100), true, 'nodeB takes over an expired lease');
  await s.release('room', 'nodeA'); // non-owner release is a no-op
  assert.equal((await s.owner('room')).nodeId, 'nodeB');
  await s.release('room', 'nodeB');
  assert.equal(await s.owner('room'), undefined);
  s.close();
});

test('P5: a DB FILE persists across separate SqliteRoomStore instances (same path)', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rooms-'));
  const file = path.join(dir, 'rooms.db');
  const a = new SqliteRoomStore(file);
  const rec = { v: 1, name: 'room/1', game: 'doudizhu', seed: 9, seats: 3, seq: 2, log: [{ seat: 0, msg: { type: 'bid3' } }], tokens: ['x', null, null], reserved: [null, null, null], lastActive: 42, createdAt: 42 };
  await a.save(rec);
  a.close();
  const b = new SqliteRoomStore(file);
  assert.deepEqual(await b.load('room/1'), rec, 'a fresh store instance reads what the first wrote');
  assert.deepEqual(await b.list(), ['room/1']);
  assert.equal(await b.claim('room/1', 'A', 1000), true);
  b.close();
  // roomDb() opens the default (:memory:) or ROOM_DB location
  const m = roomDb(':memory:');
  assert.equal(await m.load('nope'), undefined);
  m.close();
});

test('P5: hashString / digestView are stable', () => {
  assert.equal(hashString('abc'), hashString('abc'));
  assert.notEqual(hashString('abc'), hashString('abd'));
  const v = { game: 'x', seats: [] };
  assert.equal(digestView(v), hashString(JSON.stringify(v)));
});
