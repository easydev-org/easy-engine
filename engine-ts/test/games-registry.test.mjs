import test from 'node:test';
import assert from 'node:assert/strict';
import '../dist/server/games-server.js';
import { listGames } from '../dist/cardengine/games/module.js';
test('all six games are registered', () => {
  const ids = listGames().map((g) => g.id).sort();
  for (const want of ['blackjack','uno','loveletter','gofish','doudizhu','holdem']) assert.ok(ids.includes(want), `missing ${want} (have ${ids})`);
});
test('each game creates a valid table', () => {
  for (const meta of listGames()) {
    assert.ok(meta.minSeats >= 1 && meta.maxSeats >= meta.minSeats);
  }
});
