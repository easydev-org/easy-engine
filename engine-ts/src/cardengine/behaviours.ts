// Standard behaviours for a Hearthstone-like ruleset, expressed as PREDICATES over `area`/state — the way
// the engine supports very different games. Nothing here is stored on entities: capability is computed
// from the entity's current area + stats each time it is asked.
//
//   play      — CAN when area = 'hand'  ; DOES move hand → destination area + apply card effect
//   attack    — CAN when area = 'board' (or 'weapon') and not exhausted ; DOES damage (no move)
//   heroPower — CAN when area = 'hero' and not exhausted
//   chooseOne — CAN when area = 'hand' ; play + chosen branch
import {
  type GameState, type Action, type ActionResult, type Effect, type Entity,
} from './core.js';
import { areaHasRoom, resolveTarget, resource, entityResource } from './state.js';
import { stat, statByRole } from './resolution.js';
import { register } from './effects.js';

const kind = (e: Entity) => String(e.data.kind ?? '');

/** Destination area when a card is played — decided by the behaviour, per card kind. */
function destinationFor(e: Entity): string | undefined {
  switch (kind(e)) {
    case 'minion': return 'board';
    case 'weapon': return 'weapon';
    case 'spell':
    case 'secret': return 'graveyard';
    default: return undefined;
  }
}

function playEffects(state: GameState, c: Entity, action: Action): { ok: true; effects: Effect[] } | { ok: false; reason: string } {
  const cost = stat(state, c, statByRole(state, 'cost') ?? 'cost');
  const pool = resource(state, action.player, 'mana');
  if (pool.cur < cost) return { ok: false, reason: 'not enough mana' };
  const dest = destinationFor(c);
  if (!dest) return { ok: false, reason: 'cannot play this card' };
  if ((dest === 'board' || dest === 'weapon') && !areaHasRoom(state, action.player, dest)) return { ok: false, reason: `${dest} full` };
  const fx: Effect[] = [
    { kind: 'spendResource', player: action.player, key: 'mana', n: cost },
    { kind: 'move', id: c.id, to: dest, at: 'end' },
  ];
  // a freshly played character has summoning sickness: 0 action points until the next turn start
  if (dest === 'board' || dest === 'weapon') fx.push({ kind: 'setEntityResource', id: c.id, key: 'actions', cur: 0, max: 1 });
  return { ok: true, effects: fx };
}

function cardEffect(state: GameState, c: Entity, action: Action): Effect[] {
  const fx: Effect[] = [];
  const hasTarget = action.target && action.target.kind !== 'none' && resolveTarget(state, action.target);
  if (c.data.dmg !== undefined && hasTarget) fx.push({ kind: 'damage', target: action.target!, amount: Number(c.data.dmg), source: c.id });
  if (c.data.heal !== undefined && hasTarget) fx.push({ kind: 'heal', target: action.target!, amount: Number(c.data.heal), source: c.id });
  if (c.data.summon !== undefined) fx.push({ kind: 'summon', player: action.player, def: String(c.data.summon) });
  return fx;
}

// ---- play: capability = "in hand"; effect moves the card to its destination area ----
register('play', {
  can: (_s, actor) => actor.area === 'hand' ? true : 'not in hand',
  run: (state, actor, action) => {
    const base = playEffects(state, actor, action);
    if (!base.ok) return base;
    return { ok: true, effects: [...base.effects, ...cardEffect(state, actor, action)] };
  },
});

// ---- attack: capability = "on board/weapon and not exhausted"; effect does NO zone move ----
register('attack', {
  can: (_s, actor) => (actor.area === 'board' || actor.area === 'weapon') ? (entityResource(actor, 'actions').cur >= 1 ? true : 'no action points') : 'not on board',
  run: (state, actor, action): ActionResult => {
    const t = action.target ? resolveTarget(state, action.target) : undefined;
    if (!t) return { ok: false, reason: 'no target' };
    const fx: Effect[] = [
      { kind: 'spendEntityResource', id: actor.id, key: 'actions', n: 1 },
      { kind: 'damage', target: action.target!, amount: stat(state, actor, statByRole(state, 'attack') ?? 'atk'), source: actor.id },
    ];
    if (t.area === 'board') fx.push({ kind: 'damage', target: { kind: 'entity', id: actor.id }, amount: stat(state, t, statByRole(state, 'attack') ?? 'atk'), source: t.id });
    return { ok: true, effects: fx };
  },
});

// ---- heroPower: capability = "is a hero and not used this turn" ----
register('heroPower', {
  can: (_s, actor) => actor.area === 'hero' ? (entityResource(actor, 'actions').cur >= 1 ? true : 'no action points') : 'not a hero',
  run: (state, actor, action): ActionResult => {
    const cost = stat(state, actor, statByRole(state, 'cost') ?? 'cost');
    if (resource(state, action.player, 'mana').cur < cost) return { ok: false, reason: 'not enough mana' };
    const fx: Effect[] = [
      { kind: 'spendResource', player: action.player, key: 'mana', n: cost },
      { kind: 'spendEntityResource', id: actor.id, key: 'actions', n: 1 },
    ];
    if (actor.data.dmg !== undefined && action.target) fx.push({ kind: 'damage', target: action.target, amount: Number(actor.data.dmg) });
    if (actor.data.heal !== undefined && action.target) fx.push({ kind: 'heal', target: action.target, amount: Number(actor.data.heal) });
    if (actor.data.armor !== undefined) fx.push({ kind: 'addStat', id: actor.id, stat: 'armor', amount: Number(actor.data.armor) });
    return { ok: true, effects: fx };
  },
});

// ---- chooseOne: capability = "in hand"; play + chosen branch ----
register('chooseOne', {
  can: (_s, actor) => actor.area === 'hand' ? true : 'not in hand',
  run: (state, actor, action): ActionResult => {
    const branches = Number(actor.data.branches ?? 0);
    if (action.choice === undefined || action.choice < 0 || action.choice >= branches) return { ok: false, reason: 'bad choice' };
    const base = playEffects(state, actor, action);
    if (!base.ok) return base;
    const fx = [...base.effects];
    if (action.choice === 0 && actor.data.dmg0 !== undefined && action.target) fx.push({ kind: 'damage', target: action.target, amount: Number(actor.data.dmg0) });
    if (action.choice === 1 && actor.data.heal1 !== undefined) fx.push({ kind: 'heal', target: { kind: 'player', id: action.player }, amount: Number(actor.data.heal1) });
    return { ok: true, effects: fx };
  },
});
