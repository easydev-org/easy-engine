// Effect application + action resolution. A behaviour = { can(state, actor, action), run(...) }.
// `can` is a PREDICATE over state (usually checking actor.area), so there is no stored action list —
// "can play when in hand", "can attack when on board" are expressed as predicates, not entity fields.
import {
  type GameState, type PlayerId, type Entity, type EntityId, type Effect, type Action, type ActionResult,
} from './core.js';
import { entity, hero, area, areaHasRoom, resolveTarget } from './state.js';

// ---------------------------------------------------------------------------------------------------
// Effect application (primitive mutations)
// ---------------------------------------------------------------------------------------------------
function removeFromArea(state: GameState, e: Entity) {
  const p = state.players[e.owner]!;
  const a = p.areas[e.area];
  if (a) a.items = a.items.filter((id) => id !== e.id);
}

function insertIntoArea(state: GameState, e: Entity, to: string, at?: 'top' | 'end') {
  const p = state.players[e.owner]!;
  const a = p.areas[to];
  if (!a) return;
  if (at === 'top') a.items.unshift(e.id);
  else a.items.push(e.id);
  e.area = to;
}

export function applyEffect(state: GameState, eff: Effect): void {
  switch (eff.kind) {
    case 'move': { const e = entity(state, eff.id); if (!e) return; removeFromArea(state, e); insertIntoArea(state, e, eff.to, eff.at); return; }
    case 'damage': { const e = resolveTarget(state, eff.target); if (!e) return; e.stats.hp = (e.stats.hp ?? 0) - eff.amount; return; }
    case 'heal': { const e = resolveTarget(state, eff.target); if (!e) return; e.stats.hp = Math.min(e.stats.maxHp ?? e.stats.hp ?? 0, (e.stats.hp ?? 0) + eff.amount); return; }
    case 'setStat': { const e = entity(state, eff.id); if (e) e.stats[eff.stat] = eff.value; return; }
    case 'addStat': { const e = entity(state, eff.id); if (e) e.stats[eff.stat] = (e.stats[eff.stat] ?? 0) + eff.amount; return; }
    case 'destroy': { const e = entity(state, eff.id); if (!e) return; removeFromArea(state, e); insertIntoArea(state, e, 'graveyard'); return; }
    case 'summon': {
      if (!areaHasRoom(state, eff.player, eff.area ?? 'board')) return;
      const def = state.cards[eff.def]; if (!def) return;
      const token: Entity = { id: nextTokenId(), def: eff.def, name: def.name, owner: eff.player, area: eff.area ?? 'board', stats: { atk: def.atk ?? 0, hp: def.hp ?? 0, maxHp: def.hp ?? 0 }, tags: new Set(), data: { kind: def.kind, ...(def.data ?? {}) } };
      state.entities.set(token.id, token); insertIntoArea(state, token, eff.area ?? 'board'); return;
    }
    case 'draw': {
      const p = state.players[eff.player]!; const d = p.areas.deck!; const h = p.areas.hand!;
      for (let i = 0; i < eff.n; i++) {
        if (d.items.length === 0) break;
        if (h.limit !== undefined && h.items.length >= h.limit) break;
        const id = d.items.shift()!; h.items.push(id); const e = state.entities.get(id); if (e) e.area = 'hand';
      }
      return;
    }
    case 'gainMana': { const p = state.players[eff.player]!; p.maxMana = Math.min(10, p.maxMana + eff.n); p.mana = p.maxMana; return; }
    case 'spendMana': { const p = state.players[eff.player]!; p.mana = Math.max(0, p.mana - eff.n); return; }
    case 'setExhausted': { const e = entity(state, eff.id); if (e) e.exhausted = eff.value; return; }
    case 'addTag': { const e = entity(state, eff.id); if (e) e.tags.add(eff.tag); return; }
    case 'removeTag': { const e = entity(state, eff.id); if (e) e.tags.delete(eff.tag); return; }
  }
}

let tokenSeq = 1_000_000;
function nextTokenId(): EntityId { return ++tokenSeq; }
export function resetTokenSeq() { tokenSeq = 1_000_000; }

export function applyEffects(state: GameState, effects: Effect[]): void {
  for (const eff of effects) applyEffect(state, eff);
  sweepDeaths(state);
}

/** Entities at <=0 hp on a non-protected area die (moved to graveyard). */
export function sweepDeaths(state: GameState) {
  for (const e of [...state.entities.values()]) {
    if (e.area === 'graveyard' || e.area === 'hero') continue;
    const hp = e.stats.hp;
    if (hp !== undefined && hp <= 0) { removeFromArea(state, e); insertIntoArea(state, e, 'graveyard'); }
  }
}

// ---------------------------------------------------------------------------------------------------
// Behaviour registry. A behaviour has a `can` predicate (capability) and a `run` that yields effects.
// There is NO per-entity action list: capability is computed from state each time it is asked.
// ---------------------------------------------------------------------------------------------------
export interface Behaviour {
  /** Can `actor` perform this action right now? (predicate over state — chiefly actor.area) */
  can(state: GameState, actor: Entity, action: Action): true | string;
  /** Validate + produce the effects (or a rejection reason). */
  run(state: GameState, actor: Entity, action: Action): ActionResult;
}
const behaviours = new Map<string, Behaviour>();
export function register(name: string, b: Behaviour) { behaviours.set(name, b); }
export function behaviour(name: string): Behaviour | undefined { return behaviours.get(name); }

/** Can the actor perform this action type right now? (capability query, not a stored list) */
export function canPerform(state: GameState, action: { type: string; actor: EntityId; player: PlayerId; target?: unknown }): boolean {
  const actor = entity(state, action.actor);
  if (!actor) return false;
  if (actor.owner !== action.player) return false;
  if (state.turn.active !== action.player) return false;
  const b = behaviours.get(action.type);
  if (!b) return false;
  return b.can(state, actor, action as Action) === true;
}

/** All (behaviour, valid) pairs the actor can currently do — computed on demand from state. */
export function availableActions(state: GameState, actorId: EntityId, player: PlayerId): string[] {
  const actor = entity(state, actorId);
  if (!actor || actor.owner !== player || state.turn.active !== player) return [];
  const out: string[] = [];
  for (const [name, b] of behaviours) if (b.can(state, actor, { type: name, actor: actorId, player }) === true) out.push(name);
  return out;
}

/** Resolve an action: capability check, then run, then apply effects. */
export function perform(state: GameState, action: Action): ActionResult {
  const actor = entity(state, action.actor);
  if (!actor) return { ok: false, reason: 'no such entity' };
  if (actor.owner !== action.player) return { ok: false, reason: 'not your entity' };
  if (state.turn.active !== action.player) return { ok: false, reason: 'not your turn' };
  const b = behaviours.get(action.type);
  if (!b) return { ok: false, reason: 'unknown action' };
  const can = b.can(state, actor, action);
  if (can !== true) return { ok: false, reason: can };
  const res = b.run(state, actor, action);
  if (res.ok) applyEffects(state, res.effects);
  return res;
}

export { entity, hero, area, areaHasRoom, resolveTarget };
