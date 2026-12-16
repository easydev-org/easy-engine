// Effect application + action resolution. Damage/heal/destroy/summon go through the resolution engine
// (auras, triggers, replacements, SBA); simple mutations are applied directly. Behaviours stay pure
// predicates producing Effects; `perform` runs them through `resolveEffect`.
import {
  type GameState, type Entity, type Effect, type Action, type ActionResult,
} from './core.js';
import { entity } from './state.js';
import { resolveEffect, healthOf } from './resolution.js';

export function applyEffect(state: GameState, eff: Effect): void {
  resolveEffect(state, eff);
}

export function applyEffects(state: GameState, effects: Effect[]): void {
  for (const eff of effects) resolveEffect(state, eff);
}

/** Entities at <=0 effective hp (non-hero, non-graveyard) die — used by callers that mutate hp directly. */
export function sweepDeaths(state: GameState): void {
  for (const e of [...state.entities.values()]) {
    if (e.area === 'graveyard' || e.area === 'hero') continue;
    if (healthOf(state, e) <= 0) {
      const p = state.players[e.owner]!;
      const from = p.areas[e.area]; if (from) from.items = from.items.filter((x) => x !== e.id);
      const gy = p.areas.graveyard!; gy.items.push(e.id); e.area = 'graveyard';
    }
  }
}

// ---------------------------------------------------------------------------------------------------
// Behaviour registry (unchanged shape): a behaviour has a `can` predicate + `run` yielding effects.
// ---------------------------------------------------------------------------------------------------
export interface Behaviour {
  can(state: GameState, actor: Entity, action: Action): true | string;
  run(state: GameState, actor: Entity, action: Action): ActionResult;
}
const behaviours = new Map<string, Behaviour>();
export function register(name: string, b: Behaviour) { behaviours.set(name, b); }
export function behaviour(name: string): Behaviour | undefined { return behaviours.get(name); }

export function canPerform(state: GameState, action: { type: string; actor: number; player: number; target?: unknown }): boolean {
  const actor = entity(state, action.actor);
  if (!actor) return false;
  if (actor.owner !== action.player) return false;
  if (state.turn.active !== action.player) return false;
  const b = behaviours.get(action.type);
  if (!b) return false;
  return b.can(state, actor, action as Action) === true;
}

export function availableActions(state: GameState, actorId: number, player: number): string[] {
  const actor = entity(state, actorId);
  if (!actor || actor.owner !== player || state.turn.active !== player) return [];
  const out: string[] = [];
  for (const [name, b] of behaviours) if (b.can(state, actor, { type: name, actor: actorId, player }) === true) out.push(name);
  return out;
}

/** Resolve an action: capability check, then run, then apply effects through the resolution pipeline. */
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

export { entity, resolveEffect };
