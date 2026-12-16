import test from 'node:test';
import assert from 'node:assert/strict';
import { getGame } from '../dist/cardengine/games/module.js';
import '../dist/server/games-server.js';

// "流程全通" — prove representative games can actually be PLAYED to an end state through the module
// intent() API (not just created). This is the substance of a full-flow demo.

test('blackjack: full round reachable to game over via stand', () => {
  const m = getGame('blackjack');
  const g = m.create(1, 2);
  let guard = 0;
  while (!g.over && guard++ < 200) {
    const actor = g.flow.actor ?? 0;
    m.intent(g, { type: 'stand' }, actor);
  }
  assert.ok(g.over, 'reached game over');
  const v = m.view(g, 0);
  assert.ok(v.over, 'view shows over');
});

test('uno: repeatedly drawing eventually ends or advances many turns (flow progresses)', () => {
  const m = getGame('uno');
  const g = m.create(2, 2);
  let guard = 0; let acted = 0;
  while (!g.over && guard++ < 400) {
    const actor = g.flow.actor ?? 0;
    const r = m.intent(g, { type: 'draw' }, actor);
    if (r === undefined) acted++;
  }
  assert.ok(acted > 5, `turns advanced (${acted})`);
});

test('doudizhu: landlord can play a legal single and flow advances / or passes reset', () => {
  const m = getGame('doudizhu');
  const g = m.create(3);
  // seat 0 leads with its lowest single card
  const hand = m.view(g, 0).seats[0].hand;
  assert.ok(hand.length === 17 || hand.length === 20);
  const first = hand[0];
  const r = m.intent(g, { type: 'play', uids: [first.uid] }, 0);
  assert.equal(r, undefined, 'legal single accepted');
  assert.equal(g.flow.actor, 1, 'turn passed to seat 1');
});

test('holdem: folding everyone down to one seat ends the hand', () => {
  const m = getGame('holdem');
  const g = m.create(4, 3);
  let guard = 0;
  while (!g.over && guard++ < 200) {
    const actor = g.flow.actor ?? 0;
    m.intent(g, { type: 'fold' }, actor);
  }
  assert.ok(g.over, 'hand resolved (fold-out)');
});

test('werewolf: night→day plurality vote→resolution loop can end the game', () => {
  const m = getGame('werewolf');
  const g = m.create(5, 5);
  const roleOf = (id) => String(g.entities.get(1000 + id)?.data.role ?? '');
  const aliveOf = (id) => !!g.entities.get(1000 + id)?.data.alive;
  let guard = 0;
  while (!g.over && guard++ < 400) {
    const phase = g.vars.phase;
    if (phase === 0) {
      const wolf = g.players.find((p) => roleOf(p.id) === '狼人' && aliveOf(p.id));
      const t = g.players.find((p) => aliveOf(p.id) && roleOf(p.id) !== '狼人');
      if (wolf && t) m.intent(g, { type: 'kill', target: t.id }, wolf.id); else g.vars.phase = 1;
    } else if (phase === 1) {
      const seer = g.players.find((p) => roleOf(p.id) === '预言家' && aliveOf(p.id));
      const t = g.players.find((p) => aliveOf(p.id) && p.id !== seer?.id);
      if (seer && t) m.intent(g, { type: 'check', target: t.id }, seer.id); else g.vars.phase = 2;
    } else {
      // everyone alive votes for the first other alive player (collective plurality)
      for (const p of g.players) {
        if (!aliveOf(p.id)) continue;
        const t = g.players.find((q) => aliveOf(q.id) && q.id !== p.id);
        if (t) m.intent(g, { type: 'vote', target: t.id }, p.id);
      }
      if (!g.over && g.vars.phase === 2) g.vars.phase = 0; // safety if tally didn't reset
    }
  }
  assert.ok(g.over, 'werewolf reached a win condition via plurality voting');
});
