// Card engine core — a self-contained, deterministic model for turn-based card games.
// No DOM, no Pixi, no Node: pure data + pure functions, so the SAME code runs on a client, an
// authoritative server, and in unit tests.
//
// DESIGN INVARIANTS (deliberate, to support WILDLY different card games):
//  1. An entity has exactly ONE `area` string — there is no `onboard` flag, no per-area action list.
//     `board`, `hand`, `deck` are just string values; games may add any area at any time (secrets,
//     weapons, discard, exile, command zone, …) and set per-area limits.
//  2. What an entity *can do* is never stored. Capabilities are PREDICATES over state (chiefly the
//     entity's current `area` + stats + tags), evaluated on demand: "when area = hand, it can play;
//     when area = board, it can attack". This is what lets one engine host very different rulesets.
//  3. Every mutation is an Effect. Behaviours validate and return effects; zone movement is just one
//     effect among many, never a special case.
export {};
//# sourceMappingURL=core.js.map