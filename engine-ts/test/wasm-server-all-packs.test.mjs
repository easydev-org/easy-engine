import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

// A real authoritative server pointed at the shipped packs dir; a real WebSocket client joins a room for
// EACH game and the server serves that game's wasm GameView. Proves the same server hosts all 10 packs.
const PACKS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../wasm-poc/wasm-packs');
process.env.GAMES_PACK_DIR = PACKS;

const { createGamesServer } = await import('../dist/server/games-server.js');
const { getGame } = await import('../dist/cardengine/games/module.js');

const metas = Object.fromEntries(readdirSync(PACKS).filter((f) => f.endsWith('.meta.json')).map((f) => [f.replace('.meta.json', ''), JSON.parse(readFileSync(path.join(PACKS, f), 'utf8'))]));

async function waitFor(fn, ms = 3000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 40)); } return false; }

test('P1: the authoritative server serves a room for every .wasm pack', async () => {
  for (const id of Object.keys(metas)) assert.ok(await waitFor(() => getGame(id)), `${id} pack registered`);
  const srv = createGamesServer(0);
  await new Promise((r) => srv.server.on('listening', r));
  const port = srv.server.address().port;
  for (const [id, m] of Object.entries(metas)) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
    const msgs = [];
    ws.on('message', (b) => msgs.push(JSON.parse(b.toString())));
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ type: 'join', room: 'room-' + id, game: id, seats: m.minSeats }));
    const served = await waitFor(() => msgs.some((x) => x.type === 'state' && x.seats && x.seats.length === m.minSeats));
    const joined = msgs.find((x) => x.type === 'joined');
    assert.ok(joined && joined.game === id, `${id}: joined the room (game=${joined?.game})`);
    assert.ok(served, `${id}: server served a ${m.minSeats}-seat wasm GameView`);
    ws.close();
  }
  srv.wss.clients.forEach((c) => c.close());
  srv.server.close();
});
