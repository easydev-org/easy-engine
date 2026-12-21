// Room AI seats + host rules: the host adds/removes AI seats; once the table is full the AI plays by itself
// (same intent path + replay log as humans); non-hosts cannot manage AI seats; bots/host survive reload.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createGamesServer } from '../dist/server/games-server.js';
import { SqliteRoomStore } from '../dist/room-store.js';
import { connect } from './_wire.mjs';

async function withServer(fn, opts = {}) {
  const s = createGamesServer(0, { botDelayMs: 20, ...opts });
  await s.ready;
  const port = s.server.address().port;
  try { await fn(port, s); } finally { s.wss.clients.forEach((c) => c.close()); s.server.close(); try { s.store.close?.(); } catch { /* */ } }
}

test('room AI seats: host adds an AI to an empty seat; the table becomes full and the AI plays its turns', async () => {
  await withServer(async (port) => {
    const a = connect(port); await a.open();
    const room = `ai-${Date.now()}`;
    a.send({ type: 'join', room, game: 'gomoku', seats: 2, seed: 7 });
    const ja = await a.next((m) => m.type === 'joined');
    assert.equal(ja.host, true, 'first human is the host');
    await a.next((m) => m.type === 'state');
    // add an AI to seat 1
    a.send({ type: 'addBot', bot: 'heuristic', seat: 1 });
    const rm = await a.next((m) => m.type === 'room' && m.members && m.members[1]?.bot === 'heuristic');
    assert.equal(rm.members[1].joined, true);
    assert.equal(rm.members[1].name, 'AI·启发式');
    // host plays a move; the AI answers automatically (two accepted intents: host + AI)
    a.intent({ type: 'place', target: 113 });
    const v = await a.next((m) => m.type === 'state' && m.seq >= 2);
    const stones = v.table?.length ?? 0;
    assert.equal(stones, 2, 'host stone + AI reply stone on the board');
    assert.equal(v.over ?? null, null);
    a.ws.close();
  });
});

test('room AI seats: only the host may add/remove AI; a second human fills the other seat instead', async () => {
  await withServer(async (port) => {
    const a = connect(port), b = connect(port);
    await Promise.all([a.open(), b.open()]);
    const room = `ai2-${Date.now()}`;
    a.send({ type: 'join', room, game: 'gomoku', seats: 2, seed: 3 });
    const ja = await a.next((m) => m.type === 'joined');
    assert.equal(ja.host, true);
    await a.next((m) => m.type === 'state');
    b.send({ type: 'join', room, name: 'Friend' });
    const jb = await b.next((m) => m.type === 'joined');
    assert.equal(jb.seat, 1);
    assert.equal(jb.host, false);
    await b.next((m) => m.type === 'state');
    // non-host tries to remove an AI / add one -> rejected
    b.send({ type: 'addBot', bot: 'heuristic' });
    const err = await b.next((m) => m.type === 'error');
    assert.match(String(err.reason), /host/);
    // host removes an AI that does not exist -> rejected; add after removing a human? no empty seat
    a.send({ type: 'addBot', bot: 'heuristic' });
    const err2 = await a.next((m) => m.type === 'error');
    assert.match(String(err2.reason), /no empty seat/);
    a.ws.close(); b.ws.close();
  });
});

test('room AI seats: host removes an AI and a human can take the seat; bots/host persist in the store', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'airooms-'));
  const db = path.join(dir, 'rooms.db');
  const store = new SqliteRoomStore(db);
  await withServer(async (port) => {
    const a = connect(port); await a.open();
    const room = `ai3-${Date.now()}`;
    a.send({ type: 'join', room, game: 'blackjack', seats: 2, seed: 5 });
    const ja = await a.next((m) => m.type === 'joined');
    assert.equal(ja.host, true);
    await a.next((m) => m.type === 'state');
    a.send({ type: 'addBot', bot: 'heuristic', seat: 1 });
    await a.next((m) => m.type === 'room' && m.members?.[1]?.bot === 'heuristic');
    // remove the AI -> seat 1 is empty again
    a.send({ type: 'removeBot', seat: 1 });
    const rm = await a.next((m) => m.type === 'room' && m.members?.[1]?.bot === null);
    assert.equal(rm.members[1].joined, false);
    // a human can now take seat 1
    const b = connect(port); await b.open();
    b.send({ type: 'join', room, name: 'Friend' });
    const jb = await b.next((m) => m.type === 'joined');
    assert.equal(jb.seat, 1);
    a.ws.close(); b.ws.close();
  }, { store });
  // persisted record keeps bots/host fields (re-open the DB file to prove persistence)
  const store2 = new SqliteRoomStore(db);
  const names = await store2.list();
  assert.ok(names.length >= 1);
  const rec = await store2.load(names[0]);
  assert.ok(rec, 'record saved');
  assert.equal(typeof rec.host, 'number', 'host seat persisted');
  assert.ok(Array.isArray(rec.bots), 'bots array persisted');
  store2.close();
});

test('room AI seats: AI seats are skipped for humans (full when humans + bots fill the table)', async () => {
  await withServer(async (port) => {
    const a = connect(port), b = connect(port);
    await Promise.all([a.open(), b.open()]);
    const room = `ai4-${Date.now()}`;
    a.send({ type: 'join', room, game: 'doudizhu', seats: 3, seed: 2 });
    await a.next((m) => m.type === 'joined');
    await a.next((m) => m.type === 'state');
    a.send({ type: 'addBot', bot: 'heuristic', seat: 2 });
    await a.next((m) => m.type === 'room' && m.members?.[2]?.bot === 'heuristic');
    b.send({ type: 'join', room, name: 'Friend' });
    const jb = await b.next((m) => m.type === 'joined');
    assert.equal(jb.seat, 1, 'second human takes seat 1, not the AI seat 2');
    a.ws.close(); b.ws.close();
  });
});
