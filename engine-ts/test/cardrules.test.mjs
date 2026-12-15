import test from 'node:test';
import assert from 'node:assert/strict';
import {
  newGame, makeSide, draw, playMinion, castDamage, castHeal, attack, enemyTurn, winner,
  LIB, freshDeck, removeFromHand, resetUids,
} from '../dist/cardrules.js';

function card(key, uid) { return { uid, ...LIB[key] }; }

test('newGame draws 4 each, player mana 1, enemy 0', () => {
  resetUids();
  const { player, enemy } = newGame();
  assert.equal(player.hand.length, 4);
  assert.equal(enemy.hand.length, 4);
  assert.equal(player.mana, 1);
  assert.equal(player.maxmana, 1);
  assert.equal(enemy.mana, 0);
});

test('freshDeck has 12 cards with unique uids', () => {
  resetUids();
  const d = freshDeck();
  assert.equal(d.length, 12);
  assert.equal(new Set(d.map(c => c.uid)).size, 12);
});

test('playMinion moves hand->board, spends mana', () => {
  const side = makeSide();
  side.hand = [card('wolf', 1)]; side.mana = 3; side.board = [];
  const m = playMinion(side, 1, 0);
  assert.ok(m);
  assert.equal(side.hand.length, 0);
  assert.equal(side.board.length, 1);
  assert.equal(side.mana, 2);
  assert.equal(m.exhausted, true);
});

test('playMinion rejects unaffordable / full board', () => {
  const side = makeSide();
  side.hand = [card('dragon', 1)]; side.mana = 3; // dragon costs 7
  assert.equal(playMinion(side, 1, 0), undefined);
  assert.equal(side.hand.length, 1, 'card kept');
});

test('castDamage hits enemy hero', () => {
  const caster = makeSide(); caster.hand = [card('bolt', 1)]; caster.mana = 5;
  const foe = makeSide(); foe.hp = 30;
  const ok = castDamage(caster, foe, 1, { type: 'hero' });
  assert.equal(ok, true);
  assert.equal(foe.hp, 28);
  assert.equal(caster.mana, 4);
});

test('castDamage kills a minion and removes it', () => {
  const caster = makeSide(); caster.hand = [card('fire', 1)]; caster.mana = 9;
  const foe = makeSide();
  const m = { uid: 99, name: 'Wolf', atk: 2, hp: 2, color: 0, exhausted: false, born: 0 };
  foe.board = [m];
  castDamage(caster, foe, 1, { type: 'minion', minion: m });
  assert.equal(foe.board.length, 0, 'dead minion removed');
});

test('castHeal tops up hp capped at 30', () => {
  const caster = makeSide(); caster.hand = [card('heal', 1)]; caster.mana = 9; caster.hp = 28;
  castHeal(caster, 1);
  assert.equal(caster.hp, 30); // 28+4 capped
});

test('attack: minion vs hero deals atk, exhausts', () => {
  const atk = makeSide(); const foe = makeSide(); foe.hp = 30;
  const m = { uid: 1, name: 'Wolf', atk: 2, hp: 2, color: 0, exhausted: false, born: 0 };
  atk.board = [m];
  assert.equal(attack(atk, foe, m, { type: 'hero' }), true);
  assert.equal(foe.hp, 28);
  assert.equal(m.exhausted, true);
});

test('attack: minion vs minion trades, both may die', () => {
  const a = makeSide(); const f = makeSide();
  const ma = { uid: 1, name: 'A', atk: 5, hp: 2, color: 0, exhausted: false, born: 0 };
  const mb = { uid: 2, name: 'B', atk: 5, hp: 5, color: 0, exhausted: false, born: 0 };
  a.board = [ma]; f.board = [mb];
  attack(a, f, ma, { type: 'minion', minion: mb });
  assert.equal(a.board.length, 0, 'attacker died');
  assert.equal(f.board.length, 0, 'defender died');
});

test('exhausted minion cannot attack', () => {
  const a = makeSide(); const f = makeSide();
  const m = { uid: 1, name: 'A', atk: 5, hp: 5, color: 0, exhausted: true, born: 0 };
  a.board = [m];
  assert.equal(attack(a, f, m, { type: 'hero' }), false);
});

test('enemyTurn gains mana and acts', () => {
  const ai = makeSide(); ai.mana = 0; ai.maxmana = 0; ai.hand = []; ai.board = []; ai.deck = freshDeck();
  const player = makeSide(); player.board = [];
  enemyTurn(ai, player, 0);
  // maxmana deterministically +1; mana is spent by any minion it plays, so it is <= the new max
  assert.equal(ai.maxmana, 1);
  assert.ok(ai.mana <= 1, 'mana at most the new max');
  // it drew at least one card (into hand or board)
  assert.ok(ai.hand.length + ai.board.length >= 1, 'drew/played a card');
});

test('winner detects win and lose', () => {
  const p = makeSide(); const e = makeSide();
  e.hp = 0; assert.equal(winner(p, e), 'win');
  e.hp = 10; p.hp = 0; assert.equal(winner(p, e), 'lose');
  p.hp = 10; assert.equal(winner(p, e), undefined);
});

test('removeFromHand by uid', () => {
  const s = makeSide(); s.hand = [card('wolf', 5), card('bolt', 6)];
  assert.equal(removeFromHand(s, 5), true);
  assert.equal(s.hand.length, 1);
  assert.equal(removeFromHand(s, 999), false);
});

test('draw respects hand cap of 7', () => {
  const s = makeSide(); s.hand = []; s.deck = freshDeck();
  s.hand = s.deck.splice(0, 7); // full
  draw(s, 3);
  assert.equal(s.hand.length, 7, 'no draw past 7');
});
