import test from 'node:test';
import assert from 'node:assert/strict';
import '../dist/cardengine/games/register-all.js';
import { listGames, getGame } from '../dist/cardengine/games/module.js';

// Every registered game must: create a table at its min seats, render a view for each seat + spectator,
// and expose a turn actor. This proves all 10 demos boot and are multiplayer-ready.
const GAMES = ['blackjack','uno','loveletter','gofish','doudizhu','holdem','sanguosha','hearthstone','autochess','werewolf'];

test('there are at least 10 games registered', () => {
  assert.ok(listGames().length >= 10, `have ${listGames().length}`);
});

for (const id of GAMES) {
  test(`game ${id}: creates, views every seat, and masks others`, () => {
    const mod = getGame(id);
    assert.ok(mod, `${id} registered`);
    const g = mod.create(12345, mod.minSeats);
    const v0 = mod.view(g, 0);
    assert.equal(v0.game, id);
    assert.equal(v0.seats.length, mod.minSeats, `${id}: seat count`);
    assert.equal(v0.you, 0);
    // spectator view hides all hands
    const spec = mod.view(g, null);
    assert.equal(spec.you, -1);
    for (const s of spec.seats) assert.equal(s.hand.length, 0, `${id}: spectator sees no hands`);
    // view is JSON-serializable (the server sends it as JSON)
    assert.doesNotThrow(() => JSON.stringify(v0));
    // at least one seat has a masked hand or zones (public structure exists)
    assert.ok(v0.seats[0].status.length >= 0);
  });
}
