import test from 'node:test';
import assert from 'node:assert/strict';
import { getGame } from '../dist/cardengine/games/module.js';
import '../dist/cardengine/games/register-all.js';

// Play-to-completion for the games that previously only had create/view coverage.
// Drives each through module.intent() to a real end state (流程全通).

test('loveletter: full game to completion (draw/play until someone is out)', () => {
  const m = getGame('loveletter');
  const g = m.create(7);
  let guard = 0;
  while (!g.over && guard++ < 300) {
    const actor = g.flow.actor ?? 0;
    const hand = m.view(g, actor).seats[actor].hand;
    if (!hand.length) { break; }
    // play the lowest legal card (no guess => never eliminates via guard, but round ends on deck-out)
    const card = hand[0];
    m.intent(g, { type: 'play', uid: card.uid }, actor);
  }
  assert.ok(g.over, 'loveletter reached an end state');
  const v = m.view(g, 0);
  assert.ok(v.over, 'view shows over');
});

test('loveletter: Priest peek reveals opponent card value', () => {
  const m = getGame('loveletter');
  const g = m.create(3);
  // force seat 0 to hold a Priest by reshuffling: scan many seeds for a deal where seat0 can peek
  // Simpler: directly test the effect path by giving seat 0 the Priest card from the shoe.
  // (Structural test: playing a Priest sets peekN > 0 and the view surfaces it.)
  const actor = g.flow.actor ?? 0;
  const shoe = g.shared.shoe.items;
  const priestId = shoe.find((id) => Number(g.entities.get(id)?.data.value) === 2);
  if (priestId !== undefined) {
    // move priest into the actor's hand
    g.shared.shoe.items = shoe.filter((x) => x !== priestId);
    g.entities.get(priestId).area = 'hand';
    g.players[actor].areas.hand.items.push(priestId);
    m.intent(g, { type: 'play', uid: priestId }, actor);
    assert.ok(Number(g.vars[`peek${actor}`]) > 0, 'Priest peek recorded the opponent card value');
  }
});

test('gofish: full game to completion via asking', () => {
  const m = getGame('gofish');
  const g = m.create(5, 3);
  let guard = 0;
  while (!g.over && guard++ < 500) {
    const actor = g.flow.actor ?? 0;
    const view = m.view(g, actor);
    const hand = view.seats[actor].hand;
    if (!hand.length) { break; }
    const rank = hand[0].name;
    const target = (actor + 1) % g.players.length;
    m.intent(g, { type: 'ask', rank, target }, actor);
  }
  assert.ok(g.over, 'gofish reached an end state (deck exhausted)');
});

test('sanguosha: 4-seat game runs many turns without crashing (flow progresses)', () => {
  const m = getGame('sanguosha');
  const g = m.create(5);
  let guard = 0; let turns = 0;
  while (!g.over && guard++ < 60) {
    const actor = g.turn.active;
    if (g.prompt) { m.intent(g, { type: 'pass' }, g.prompt.player); continue; }
    const r = m.intent(g, { type: 'end' }, actor);
    if (r === undefined) turns++;
  }
  assert.ok(turns >= 5, `sanguosha advanced turns (${turns})`);
});

test('hearthstone: 2-seat game ends (play minions, attack hero each turn)', () => {
  const m = getGame('hearthstone');
  const g = m.create(5);
  let guard = 0;
  while (!g.over && guard++ < 800) {
    const actor = g.turn.active;
    const view = m.view(g, actor);
    const hero0 = g.players[0].hero, hero1 = g.players[1].hero;
    const targetHero = actor === 0 ? hero1 : hero0;
    // 1) play any affordable minion from hand
    for (const c of view.seats[actor].hand) {
      const r = m.intent(g, { type: 'play', actor: c.uid }, actor);
      if (r === undefined) break;
    }
    // 2) attack with all non-exhausted minions
    const board = m.view(g, actor).seats[actor].zones?.['随从'] ?? [];
    for (const b of board) m.intent(g, { type: 'attack', actor: b.uid, target: { kind: 'entity', id: targetHero } }, actor);
    // 3) end turn
    m.intent(g, { type: 'end' }, actor);
  }
  assert.ok(g.over, 'hearthstone reached a game over (someone died)');
});

test('autochess: buy, ready, and play multiple rounds to elimination (economy loop)', () => {
  const m = getGame('autochess');
  const g = m.create(9);
  let guard = 0;
  while (!g.over && guard++ < 60) {
    if ((g.vars.phase ?? 0) === 0) {
      // each side buys the cheapest affordable unit, then readies
      for (const seat of [0, 1]) {
        const shop = m.view(g, seat).table;
        const gold = g.vars[`lives${seat}`] ?? 0; void gold;
        if (shop[0]) m.intent(g, { type: 'buy', uid: shop[0].uid }, seat);
        m.intent(g, { type: 'ready' }, seat);
      }
    } else { m.intent(g, { type: 'ready' }, 0); }
  }
  assert.ok(g.over, 'autochess reached elimination after multiple rounds');
});
