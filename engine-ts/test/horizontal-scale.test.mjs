import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createGamesServer, routeRoom } from '../dist/server/games-server.js';
import { SqliteRoomStore } from '../dist/room-store.js';
import { registerWasmPacks } from '../dist/cardengine/games/wasm-registry.js';
import { connect, encodeControl } from './_wire.mjs';

const PACKS = new URL('../../wasm-poc/wasm-packs', import.meta.url).pathname;
process.env.GAMES_PACK_DIR = PACKS;
process.env.RATE_LIMIT = '0';
await registerWasmPacks(PACKS);

const waitFor = async (fn, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 30)); } return false; };
const dir = () => mkdtempSync(path.join(tmpdir(), 'rooms-'));
const dbPath = () => path.join(dir(), 'rooms.db');

test('P5: a room migrates to another node (rebuild from the replayable record) with state + tokens intact', async () => {
  const d = dbPath();
  // two independent server nodes sharing one room store directory
  const A = createGamesServer(0, { store: new SqliteRoomStore(d), nodeId: 'node-1', leaseTtlMs: 200 });
  const B = createGamesServer(0, { store: new SqliteRoomStore(d), nodeId: 'node-2', leaseTtlMs: 200 });
  await Promise.all([A.ready, B.ready]);
  const pa = A.server.address().port, pb = B.server.address().port;

  // 1) on node A: open a blackjack room, play an intent
  const c1 = connect(pa); await c1.open();
  c1.send({ type: 'join', room: 'r1', game: 'blackjack', seats: 1, seed: 42 });
  const joined = await c1.next((m) => m.type === 'joined');
  assert.ok(joined.token, 'got a seat token');
  await c1.next((m) => m.type === 'state');
  c1.intent({ type: 'stand' });
  const overA = await c1.next((m) => m.type === 'state' && m.over != null);
  assert.ok(overA.over != null, 'round resolved on node A');

  // 2) node A dies (socket + server gone); its lease expires (ttl 200ms)
  c1.ws.close();
  await A.close();
  await new Promise((r) => setTimeout(r, 300));

  // 3) node B joins the same room using the persisted record → it rebuilds the game by create+replay
  const c2 = connect(pb); await c2.open();
  c2.send({ type: 'join', room: 'r1', game: 'blackjack', seats: 1, token: joined.token });
  const joinedB = await c2.next((m) => m.type === 'joined');
  assert.equal(joinedB.reconnected, true, 'reconnected with the saved token on node B');
  assert.equal(joinedB.seat, 0);
  const vB = await c2.next((m) => m.type === 'state');
  assert.ok(vB.over != null, 'node B rebuilt the resolved game from the intent log (same state)');
  assert.deepEqual(vB.seats.map((s) => s.handCount), overA.seats.map((s) => s.handCount), 'same hand counts after migration');

  // 4) verify endpoint: replaying the log on a fresh game reproduces the live view exactly
  c2.send({ type: 'verify' });
  const ver = await c2.next((m) => m.type === 'verify');
  assert.equal(ver.ok, true, 'server-side replay verification matches the live state');
  assert.ok(ver.log >= 1, 'the intent log has entries');

  c2.ws.close();
  await B.close();
});

test('P5: a room is owned by one node at a time (leased) — a second node cannot steal a live room', async () => {
  const d = dbPath();
  const A = createGamesServer(0, { store: new SqliteRoomStore(d), nodeId: 'node-1', leaseTtlMs: 60_000 });
  const B = createGamesServer(0, { store: new SqliteRoomStore(d), nodeId: 'node-2', leaseTtlMs: 60_000 });
  await Promise.all([A.ready, B.ready]);

  const c1 = connect(A.server.address().port); await c1.open();
  c1.send({ type: 'join', room: 'live', game: 'uno', seats: 2 });
  await c1.next((m) => m.type === 'joined');

  const c2 = connect(B.server.address().port); await c2.open();
  c2.send({ type: 'join', room: 'live', game: 'uno', seats: 2 });
  const err = await c2.next((m) => m.type === 'error');
  assert.match(err.reason, /hosted elsewhere/);
  assert.equal(err.owner, 'node-1');

  c1.ws.close(); c2.ws.close();
  await A.close(); await B.close();
});

test('P5: idle rooms are reaped after the TTL (no unbounded room/memory leak)', async () => {
  const d = dbPath();
  const A = createGamesServer(0, { store: new SqliteRoomStore(d), nodeId: 'node-1', roomTtlMs: 150, roomExpireMs: 100_000 });
  await A.ready;
  const c1 = connect(A.server.address().port); await c1.open();
  c1.send({ type: 'join', room: 'idle', game: 'blackjack', seats: 1 });
  await c1.next((m) => m.type === 'joined');
  assert.equal(A.rooms.size, 1);
  c1.ws.close();
  // reaper runs every max(200, ttl/2) ms; wait enough for a tick + ttl
  assert.ok(await waitFor(() => A.rooms.size === 0, 3000), 'idle room removed from the in-memory map');
  await A.close();
});

test('P5: an expired room record is deleted from the store after ROOM_EXPIRE_MS', async () => {
  const d = dbPath();
  const store = new SqliteRoomStore(d);
  const A = createGamesServer(0, { store, nodeId: 'node-1', roomTtlMs: 120, roomExpireMs: 150 });
  await A.ready;
  const c = connect(A.server.address().port); await c.open();
  c.send({ type: 'join', room: 'old', game: 'blackjack', seats: 1 });
  await c.next((m) => m.type === 'joined');
  c.ws.close();
  assert.ok(await waitFor(async () => (await store.load('old')) === undefined, 4000), 'expired record removed from the store');
  await A.close();
});

test('P5: routeRoom is deterministic and spreads rooms across nodes', () => {
  const nodes = ['a:1', 'b:2', 'c:3'];
  assert.equal(routeRoom('r1', nodes), routeRoom('r1', nodes), 'same room -> same node');
  const seen = new Set();
  for (let i = 0; i < 60; i++) seen.add(routeRoom('room-' + i, nodes));
  assert.equal(seen.size, 3, 'rooms spread over all nodes');
});
