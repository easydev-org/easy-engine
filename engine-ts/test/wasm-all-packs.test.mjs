import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerWasmPacks } from '../dist/cardengine/games/wasm-registry.js';
import { getGame, listGames } from '../dist/cardengine/games/module.js';

const PACKS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../wasm-poc/wasm-packs');
const meta = Object.fromEntries(readdirSync(PACKS).filter((f) => f.endsWith('.meta.json')).map((f) => [f.replace('.meta.json', ''), JSON.parse(readFileSync(path.join(PACKS, f), 'utf8'))]));

test('P1: every ported game is shipped as a loadable .wasm pack', async () => {
  const ids = await registerWasmPacks(PACKS);
  assert.equal(ids.length, 15, `registerWasmPacks found ${ids.length} packs: ${ids.join(',')}`);
  const registered = new Set(listGames().map((g) => g.id));
  for (const id of ids) assert.ok(registered.has(id), `${id} is a registered game`);
});

test('P1: every pack creates a game and returns a valid GameView', async () => {
  await registerWasmPacks(PACKS);
  for (const [id, m] of Object.entries(meta)) {
    const mod = getGame(id);
    assert.ok(mod, `${id} registered`);
    const g = mod.create(7, m.minSeats);
    const v = mod.view(g, 0);
    assert.equal(typeof v.game, 'string', `${id} view has a game id`);
    assert.ok(Array.isArray(v.seats) && v.seats.length === m.minSeats, `${id} view has ${m.minSeats} seats`);
    assert.ok(v.turn && 'actor' in v.turn, `${id} has a turn`);
  }
});
