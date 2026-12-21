// AI layer — generic "see state → act" loop for every game (no per-game AI code required):
//   · actions  — expand the prompt DSL (select/target/payload) into concrete intents (same mapping as UI)
//   · hints    — optional per-game extras (Doudizhu combinations, Love Letter guesses, …)
//   · observation — fixed-size masked numeric vector from a per-seat GameView
//   · env      — GameEnv { observe, candidates, step, clone, rewards } over any GameModule
//   · bots     — random / heuristic / shallow search (baseline opponents, play-through tests)
//   · arena    — self-play episodes + evaluation (also RL rollout source)
export * from './actions.js';
export * from './hints.js';
export * from './observation.js';
export * from './env.js';
export * from './bots.js';
export * from './arena.js';
export * from './policy.js';
