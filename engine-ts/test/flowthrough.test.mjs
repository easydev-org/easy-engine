import test from 'node:test';
import assert from 'node:assert/strict';
import { getGame } from '../dist/cardengine/games/module.js';
import '../dist/cardengine/games/register-all.js';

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

test('doudizhu: bidding picks a landlord who receives the 3 bottom cards, then play begins', () => {
  const m = getGame('doudizhu');
  const g = m.create(3);
  // seat 0 passes, seat 1 bids 3 -> seat 1 is landlord
  m.intent(g, { type: 'bid', value: 0 }, 0);
  m.intent(g, { type: 'bid3' }, 1);
  assert.equal(g.vars.landlord, 1, 'seat 1 won the bid as landlord');
  assert.equal(g.vars.phase, 1, 'play phase started');
  const hand = m.view(g, 1).seats[1].hand;
  assert.equal(hand.length, 20, 'landlord holds 17 + 3 bottom = 20');
  assert.equal(g.flow.actor, 1, 'landlord leads');
  // landlord can play a legal single
  const first = hand[0];
  const r = m.intent(g, { type: 'play', uids: [first.uid] }, 1);
  assert.equal(r, undefined, 'legal single accepted after bidding');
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

test('werewolf: night(wolves→seer→witch)→day plurality vote→win (with witch/hunter roles)', () => {
  const m = getGame('werewolf');
  const g = m.create(5, 6);
  const roleOf = (id) => String(g.entities.get(1000 + id)?.data.role ?? '');
  const aliveOf = (id) => !!g.entities.get(1000 + id)?.data.alive;
  let guard = 0;
  while (!g.over && guard++ < 500) {
    const phase = g.vars.phase;
    if (phase === 0) {
      const wolf = g.players.find((p) => roleOf(p.id) === '狼人' && aliveOf(p.id));
      const t = g.players.find((p) => aliveOf(p.id) && roleOf(p.id) !== '狼人');
      if (wolf && t) m.intent(g, { type: 'kill', target: t.id }, wolf.id); else g.vars.phase = 1;
    } else if (phase === 1) {
      const seer = g.players.find((p) => roleOf(p.id) === '预言家' && aliveOf(p.id));
      const t = g.players.find((p) => aliveOf(p.id) && p.id !== seer?.id);
      if (seer && t) m.intent(g, { type: 'check', target: t.id }, seer.id); else g.vars.phase = 2;
    } else if (phase === 2) {
      const witch = g.players.find((p) => roleOf(p.id) === '女巫' && aliveOf(p.id));
      if (witch) m.intent(g, { type: 'pass' }, witch.id); else g.vars.phase = 3;
    } else if (phase === 3) {
      for (const p of g.players) {
        if (!aliveOf(p.id)) continue;
        const t = g.players.find((q) => aliveOf(q.id) && q.id !== p.id);
        if (t) m.intent(g, { type: 'vote', target: t.id }, p.id);
      }
      if (!g.over && g.vars.phase === 99) break;
      // safety: if a hunter is pending a shot, shoot someone
      if (g.vars.pendingHunter >= 0) { const t = g.players.find((q) => aliveOf(q.id)); if (t) m.intent(g, { type: 'shoot', target: t.id }, g.vars.pendingHunter); }
      if (!g.over && g.vars.phase === 3) g.vars.phase = 0;
    } else break;
  }
  assert.ok(g.over, 'werewolf reached a win condition via the full night/day loop');
});
