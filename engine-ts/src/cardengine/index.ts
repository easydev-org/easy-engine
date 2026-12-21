// Card engine core — public surface. A deterministic, DOM-free model for turn-based card games:
//  - entities + components (traits), zones as data with per-zone limits,
//  - actions (behaviours) as the only way to mutate state; zone movement is a normal effect,
//  - pure functions over GameState, shared by client (render) and server (authority).
export * from './core.js';
export * from './state.js';
export * from './effects.js';
export * from './resolution.js';
// registering the standard behaviours on import makes the ruleset usable out of the box
export * from './behaviours.js';
export * from './ruleset.js';
export * from './persist.js';
// combat (damage/heal/death) is a LIBRARY, not core — importing it registers those effect kinds
export * from './combat.js';
export * from './flow.js';
export * as sanguosha from './sanguosha.js';

// AI layer (actions/env/observation/bots/arena) — generic for every game
export * as ai from './ai/index.js';
