import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MemoryRoomStore, FileRoomStore, hashString, digestView } from '../dist/room-store.js';

test('P5: MemoryRoomStore save/load/remove + list', async () => {
  const s = new MemoryRoomStore(() => 1000);
  const rec = { v: 1, name: 'r1', game: 'uno', seed: 5, seats: 2, seq: 3, log: [{ seat: 0, msg: { type: 'draw' } }], tokens: ['t0', undefined], reserved: [null, null], lastActive: 1000, createdAt: 1000 };
  await s.save(rec);
  const back = await s.load('r1');
  assert.deepEqual(back, rec);
  assert.deepEqual(await s.list(), ['r1']);
  // load returns a clone (mutating it does not affect the store)
  back.log.push({ seat: 1, msg: { type: 'draw' } });
  assert.equal((await s.load('r1')).log.length, 1);
  await s.remove('r1');
  assert.equal(await s.load('r1'), undefined);
});

test('P5: RoomStore lease — one owner at a time, expires for takeover', async () => {
  let t = 1000;
  const s = new MemoryRoomStore(() => t);
  assert.equal(await s.claim('room', 'nodeA', 100), true);
  assert.equal(await s.claim('room', 'nodeB', 100), false, 'nodeB cannot claim while nodeA holds it');
  assert.equal((await s.owner('room')).nodeId, 'nodeA');
  // nodeA renews: allowed by same owner
  t = 1050;
  assert.equal(await s.claim('room', 'nodeA', 100), true);
  // ttl passes: nodeB can take over
  t = 1200;
  assert.equal(await s.owner('room'), undefined, 'lease expired');
  assert.equal(await s.claim('room', 'nodeB', 100), true);
  // release by a non-owner does nothing
  await s.release('room', 'nodeA');
  assert.equal((await s.owner('room')).nodeId, 'nodeB');
  await s.release('room', 'nodeB');
  assert.equal(await s.owner('room'), undefined);
});

test('P5: FileRoomStore persists across separate store instances (same directory)', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rooms-'));
  const a = new FileRoomStore(dir);
  const rec = { v: 1, name: 'room/1', game: 'doudizhu', seed: 9, seats: 3, seq: 2, log: [{ seat: 0, msg: { type: 'bid3' } }], tokens: ['x', null, null], reserved: [null, null, null], lastActive: 42, createdAt: 42 };
  await a.save(rec);
  const b = new FileRoomStore(dir);
  assert.deepEqual(await b.load('room/1'), rec, 'a fresh store instance reads what the first wrote');
  assert.deepEqual(await b.list(), ['room/1']);
  // lease via file store: one owner, expiry allows takeover
  assert.equal(await a.claim('room/1', 'A', 1000), true);
  assert.equal(await b.claim('room/1', 'B', 1000), false, 'lease file blocks another process');
  a.clear();
});

test('P5: hashString / digestView are stable', () => {
  assert.equal(hashString('abc'), hashString('abc'));
  assert.notEqual(hashString('abc'), hashString('abd'));
  const v = { game: 'x', seats: [] };
  assert.equal(digestView(v), hashString(JSON.stringify(v)));
});
