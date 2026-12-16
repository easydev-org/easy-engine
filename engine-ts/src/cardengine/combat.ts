// combat.ts — the DAMAGE / HEAL / DEATH rules library (NOT engine core).
//
// The engine core knows only stat / zone / move / raise. This module registers the conventional combat
// effect kinds (damage, heal, destroy, sba) and the death sweep as an OPTIONAL library, so a game that
// has no notion of "damage" simply never imports it — and the engine never runs a line of damage/death
// code for that game.
//
// It is built entirely on the primitives the engine exposes:
//   - damage  = bump the `damage` counter (hp = maxHp − damage), fire the `damage` event
//   - heal    = lower the counter, fire the `heal` event
//   - death   = SBA: any in-play entity at hp ≤ 0 → move to graveyard + fire `death`
//   - destroy = push hp to lethal, then SBA
//
// This is exactly "damage/heal/death as a ruleset library you import", not an engine primitive.
import type { GameState, Entity, EntityId, Effect, GameEvent } from './core.js';
import {
  type ResolveCtx, registerEffectHandler, onPromptClosed,
  allTriggerEntities, drainTriggers, applyMove, entity, resolveTarget, healthOf,
  isLethal, handleDeaths, commitDeath, lethalEntities, enterDying,
} from './resolution.js';

/** Bump the damage counter without emitting (used by the handlers below). */
function rawDamage(state: GameState, id: EntityId, amount: number) {
  const e = entity(state, id); if (!e) return;
  e.damage = (e.damage ?? 0) + amount;
}
function rawHeal(state: GameState, id: EntityId, amount: number) {
  const e = entity(state, id); if (!e) return;
  e.damage = Math.max(0, (e.damage ?? 0) - amount);
}

/** Run replacement effects for `damage`/`heal`, returning the (possibly rewritten) amount. */
function applyReplacements(state: GameState, kind: 'damage' | 'heal', targetId: EntityId, amount: number, source: EntityId | undefined): number {
  for (const src of allTriggerEntities(state)) {
    for (const r of src.replacements ?? []) {
      if (r.on !== kind) continue;
      const ev = { type: kind, target: targetId, amount, ...(source !== undefined ? { source } : {}) } as GameEvent;
      if (!r.when(state, ev, src)) continue;
      const rv = r.replace(state, ev, src);
      if (typeof rv === 'number') amount = rv;
      if (amount <= 0) return 0;
    }
  }
  return amount;
}

/** The combat library's effect handlers. Register them once by importing this module. */
const damageHandler = (state: GameState, eff: Effect, ctx: ResolveCtx, out: GameEvent[]): GameEvent[] => {
  if (eff.kind !== 'damage') return out;
  const t = resolveTarget(state, eff.target); if (!t) return out;
  const amount = applyReplacements(state, 'damage', t.id, eff.amount, eff.source);
  if (amount <= 0) return out; // fully prevented
  rawDamage(state, t.id, amount);
  const ev: GameEvent = { type: 'damage', target: t.id, amount, ...(eff.source !== undefined ? { source: eff.source } : {}) };
  out.push(ev);
  drainTriggers(state, ev, ctx, out);
  handleDeaths(state, ctx, out);
  return out;
};

const healHandler = (state: GameState, eff: Effect, ctx: ResolveCtx, out: GameEvent[]): GameEvent[] => {
  if (eff.kind !== 'heal') return out;
  const t = resolveTarget(state, eff.target); if (!t) return out;
  const amount = applyReplacements(state, 'heal', t.id, eff.amount, eff.source);
  if (amount <= 0) return out;
  rawHeal(state, t.id, amount);
  const ev: GameEvent = { type: 'heal', target: t.id, amount, ...(eff.source !== undefined ? { source: eff.source } : {}) };
  out.push(ev);
  drainTriggers(state, ev, ctx, out);
  return out;
};

const destroyHandler = (state: GameState, eff: Effect, ctx: ResolveCtx, out: GameEvent[]): GameEvent[] => {
  if (eff.kind !== 'destroy') return out;
  const e = entity(state, eff.id); if (!e) return out;
  e.damage = healthOf(state, e) + 999; // lethal
  handleDeaths(state, ctx, out);
  return out;
};

const sbaHandler = (state: GameState, _eff: Effect, ctx: ResolveCtx, out: GameEvent[]): GameEvent[] => {
  handleDeaths(state, ctx, out);
  return out;
};

/** Register the combat library. Idempotent; call on import (done at the bottom) or from a ruleset. */
export function installCombat(): void {
  registerEffectHandler('damage', damageHandler);
  registerEffectHandler('heal', healHandler);
  registerEffectHandler('destroy', destroyHandler);
  registerEffectHandler('sba', sbaHandler);
  // when a prompt (e.g. 濒死求桃) closes, resolve the dying state / run SBA — combat's job, not core's
  onPromptClosed((state, out) => {
    if (state.dying) {
      const d = state.dying; state.dying = null;
      const e = entity(state, d.entity);
      if (e && isLethal(state, e)) commitDeath(state, e, { depth: 0 }, out);
      handleDeaths(state, { depth: 0 }, out);
    }
  });
}

// Auto-install when this module is imported (so `import './combat.js'` is enough).
installCombat();

// re-exports so a ruleset can use the death helpers directly if it wants custom combat
export { handleDeaths, commitDeath, isLethal, lethalEntities, enterDying };
