// Effect application + action resolution. Damage/heal/destroy/summon go through the resolution engine
// (auras, triggers, replacements, SBA); simple mutations are applied directly. Behaviours stay pure
// predicates producing Effects; `perform` runs them through `resolveEffect`.
import {
  type GameState, type Entity, type Effect, type Action, type ActionResult, type PlayerId,
} from './core.js';
import { entity } from './state.js';
import { canAct } from './flow.js';
import { resolveEffect, healthOf, closePrompt } from './resolution.js';

export function applyEffect(state: GameState, eff: Effect): void {
  resolveEffect(state, eff);
}

export function applyEffects(state: GameState, effects: Effect[]): void {
  for (let i = 0; i < effects.length; i++) {
    resolveEffect(state, effects[i]!);
    // a behaviour opened a response window: stash the REST of this batch and stop (pause)
    if (state.prompt) { state.pending.push(...effects.slice(i + 1)); return; }
  }
}

/** Entities at <=0 effective hp (non-hero, non-graveyard) die — used by callers that mutate hp directly. */
export function sweepDeaths(state: GameState): void {
  for (const e of [...state.entities.values()]) {
    if (e.area === 'graveyard' || e.area === 'hero') continue;
    if (healthOf(state, e) <= 0) {
      const p = state.players[e.owner]!;
      const from = state.shared[e.area] ?? p.areas[e.area];
      if (from) from.items = from.items.filter((x) => x !== e.id);
      const gy = state.shared.graveyard ?? p.areas.graveyard!;
      gy.items.push(e.id); e.area = 'graveyard';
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
  const inResponse = state.prompt && state.prompt.player === action.player;
  if (inResponse) {
    if (state.prompt!.allow && !state.prompt!.allow.includes(action.type)) return false;
  } else if (!canAct(state, action.player)) {
    return false;
  }
  const b = behaviours.get(action.type);
  if (!b) return false;
  return b.can(state, actor, action as Action) === true;
}

export function availableActions(state: GameState, actorId: number, player: number): string[] {
  const actor = entity(state, actorId);
  if (!actor || actor.owner !== player) return [];
  const inResponse = state.prompt && state.prompt.player === player;
  if (!inResponse && !canAct(state, player)) return [];
  const allow = inResponse ? state.prompt!.allow : undefined;
  const out: string[] = [];
  for (const [name, b] of behaviours) {
    if (allow && !allow.includes(name)) continue;
    if (b.can(state, actor, { type: name, actor: actorId, player }) === true) out.push(name);
  }
  return out;
}

/** Resolve an action: capability check, then run, then apply effects through the resolution pipeline. */
export function perform(state: GameState, action: Action): ActionResult {
  const actor = entity(state, action.actor);
  if (!actor) return { ok: false, reason: 'no such entity' };
  if (actor.owner !== action.player) return { ok: false, reason: 'not your entity' };

  // During a response window the prompted player may act OUT OF TURN — restricted to `allow`, except
  // that 'pass' (declining) is always legal while a window is open for them.
  const inResponse = state.prompt && state.prompt.player === action.player;
  if (inResponse) {
    if (action.type !== 'pass' && state.prompt!.allow && !state.prompt!.allow.includes(action.type)) {
      return { ok: false, reason: 'not allowed in this window' };
    }
  } else if (action.type === 'pass') {
    return { ok: false, reason: 'nothing to pass' };
  } else if (!canAct(state, action.player)) {
    return { ok: false, reason: 'not your turn' };
  }

  const b = behaviours.get(action.type);
  if (!b) return { ok: false, reason: 'unknown action' };
  const can = b.can(state, actor, action);
  if (can !== true) return { ok: false, reason: can };
  const res = b.run(state, actor, action);
  if (!res.ok) return res;

  if (inResponse) {
    // responding closes the window, applies its effects, then advances any queued windows / the
    // paused continuation (insert-before-continue). If the response itself opened a new window, keep it.
    state.prompt = undefined;
    applyEffects(state, res.effects);
    if (!state.prompt) closePrompt(state);
  } else {
    applyEffects(state, res.effects);
  }
  return res;
}

/**
 * The prompted player declines. Declining is itself an ACTION ('pass'): it goes through the same
 * capability + effects pipeline as everything else, so a pass can carry consequences (prompt.onPass,
 * e.g. "didn't play 闪 → take this damage"). `pass()` is just a convenience wrapper around perform.
 */
export function pass(state: GameState, player: PlayerId): { ok: boolean; reason?: string } {
  if (!state.prompt || state.prompt.player !== player) return { ok: false, reason: 'no prompt for you' };
  const hero = state.players[player]!.hero;
  const res = perform(state, { type: 'pass', actor: hero, player });
  return res.ok ? { ok: true } : { ok: false, reason: res.reason };
}

// The built-in 'pass' behaviour: legal only while a window is open for the player. Its effects are the
// window's `onPass` consequences; the generic in-response flow then closes the window and advances.
register('pass', {
  can: (state, _actor, action) => (state.prompt && state.prompt.player === action.player) ? true : 'no window to pass',
  run: (state, _actor, action) => ({ ok: true, effects: [...(state.prompt?.onPass ?? [])] }),
});

export { entity, resolveEffect };
