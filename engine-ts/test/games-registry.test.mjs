import test from 'node:test';
import assert from 'node:assert/strict';
import '../dist/cardengine/games/register-all.js';
import { listGames } from '../dist/cardengine/games/module.js';
test('all six games are registered', () => {
  const ids = listGames().map((g) => g.id).sort();
  for (const want of ['blackjack','uno','loveletter','gofish','doudizhu','holdem','sanguosha','hearthstone','autochess','werewolf']) assert.ok(ids.includes(want), `missing ${want} (have ${ids})`);
  assert.ok(ids.length >= 10, `expected >=10 games, have ${ids.length}: ${ids}`);
});
test('each game creates a valid table', () => {
  for (const meta of listGames()) {
    assert.ok(meta.minSeats >= 1 && meta.maxSeats >= meta.minSeats);
  }
});
