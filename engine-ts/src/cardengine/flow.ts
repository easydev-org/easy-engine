// flow.ts — the GAME-FLOW primitive: who may act, in what step.
//
// The engine no longer hardcodes "it is `turn.active`'s turn". Instead a game declares its flow and may
// plug in `canAct`. Default policy (no override) = "the current flow actor may act" (strict turn-based).
// A simultaneous game sets flow.actor = null (everyone may act); a no-turn game overrides canAct to true.

import type { GameState, PlayerId, Effect } from './core.js';

/** A pluggable policy deciding whether `player` may act right now. Defaults to the flow actor rule. */
export type CanActFn = (state: GameState, player: PlayerId) => boolean;

const defaultCanAct: CanActFn = (state, player) => {
  if (state.flow.actor === null) return true;      // simultaneous: anyone
  return state.flow.actor === player;
};

let canActImpl: CanActFn = defaultCanAct;
/** Install a custom action-permission policy (e.g. "any player with ≥1 action point", "phase-gated"). */
export function setCanAct(fn: CanActFn): void { canActImpl = fn; }
export function resetCanAct(): void { canActImpl = defaultCanAct; }
/** May `player` act right now? Consulted by perform()/availableActions(). */
export function canAct(state: GameState, player: PlayerId): boolean {
  // a response window always authorises the prompted player (out of turn) — that is not flow
  if (state.prompt && state.prompt.player === player) return true;
  return canActImpl(state, player);
}

/** Sync the legacy `turn` mirror from flow so existing readers stay correct. */
export function syncTurnMirror(state: GameState): void {
  state.turn = { active: state.flow.actor ?? state.turn.active, number: state.flow.round, phase: state.flow.steps[state.flow.step] ?? state.turn.phase };
}

/**
 * Advance the flow to its next step; if the step list wraps, advance to the next actor (from queue, or
 * the next seat). Fires a `flowAdvance` custom event so any field entity can react. Returns events.
 */
export function advanceFlow(state: GameState): void {
  const f = state.flow;
  f.step += 1;
  if (f.step >= f.steps.length) {
    f.step = 0;
    // rotate actor: pop queue, else next seat after current
    if (f.queue.length > 0) { f.actor = f.queue.shift()!; }
    else if (f.actor !== null) { f.actor = (f.actor + 1) % state.players.length; }
    f.round += 1;
  }
  syncTurnMirror(state);
}

/** Set the flow to a specific actor (e.g. starting player) and reset to step 0. */
export function setFlowActor(state: GameState, actor: PlayerId | null): void {
  state.flow.actor = actor; state.flow.step = 0;
  syncTurnMirror(state);
}
