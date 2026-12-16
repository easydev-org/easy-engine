import test from 'node:test';
import assert from 'node:assert/strict';
import { uno } from '../dist/cardengine/games/uno.js';
import { inArea, entity } from '../dist/cardengine/state.js';

// Put a specific card into a seat's hand with given color/name.
function give(g, seat, name, color) {
  const id = g.counters.nextId++;
  g.entities.set(id, { id, def: name, name, owner: seat, area: 'hand', stats: {}, tags: new Set(), data: { kind: 'uno', color }, damage: 0 });
  inArea(g, seat, 'hand'); g.players[seat].areas.hand.items.push(id);
  return id;
}

test('uno: playing a wild REQUIRES a color choice', () => {
  const g = uno.create(1, 2);
  g.flow.actor = 0;
  const wild = give(g, 0, 'wild', 'wild');
  const r = uno.intent(g, { type: 'play', uid: wild }, 0);
  assert.equal(r, 'wild needs a color (red/yellow/green/blue)', 'wild without a color is rejected');
  // correct card still in hand
  assert.ok(inArea(g, 0, 'hand').some((e) => e.id === wild));
});

test('uno: after a wild, matching is against the CHOSEN color (faithful)', () => {
  const g = uno.create(1, 2);
  g.flow.actor = 0;
  const wild = give(g, 0, 'wild', 'wild');
  const r = uno.intent(g, { type: 'play', uid: wild, color: 'blue' }, 0);
  assert.equal(r, undefined, 'wild with color accepted');
  // active color is now blue
  assert.equal(Number(g.vars.activeColor), ['red','yellow','green','blue'].indexOf('blue'));
  // seat 1 holds a red card and a blue card. Red is NOT playable (top rank may differ), blue IS.
  // Force top card rank to something neither shares by setting hand cards' names distinct from top.
  const red = give(g, 1, 'r7', 'red');
  const blue = give(g, 1, 'b9', 'blue');
  g.flow.actor = 1;
  // find top card rank
  const topId = g.shared.pile.items[g.shared.pile.items.length - 1];
  const topName = entity(g, topId).name;
  // Only assert blue matches by color; red matches only if rank equals top (avoid by using a rank != top)
  const anyBluePlayable = uno.intent(g, { type: 'play', uid: blue }, 1);
  assert.equal(anyBluePlayable, undefined, 'a blue card matches the chosen blue');
  void red; void topName;
});

test('uno: a non-matching color card cannot be played after a wild', () => {
  const g = uno.create(2, 2);
  g.flow.actor = 0;
  const wild = give(g, 0, 'wild', 'wild');
  uno.intent(g, { type: 'play', uid: wild, color: 'green' }, 0);
  // seat 1 gets a red card whose rank differs from the wild's rank ('wild')
  const red = give(g, 1, 'r5', 'red');
  g.flow.actor = 1;
  const r = uno.intent(g, { type: 'play', uid: red }, 1);
  assert.equal(r, 'illegal card', 'red does not match the chosen green (and rank differs)');
});
