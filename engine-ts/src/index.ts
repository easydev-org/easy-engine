// easy-engine (card games) — public API. The shipped product is the 10-game card engine + the generic
// authoritative server + the browser client. Everything here is used by that product; there is no other target.
export * from './net.js';
export * from './net-codec.js';
export * from './theme.js';
export * from './qr.js';
export * from './lan-discovery.js';
export * from './hardening.js';
export * from './room-store.js';
export * from './presentation.js';
export * from './layout.js';
// NOTE: renderer.ts is DOM-only and is bundled by the browser entry (games-ui), not re-exported from the Node API.
export * as cardengine from './cardengine/index.js';
// AI layer (generic GameEnv / observation / bots / arena)
export * as ai from './cardengine/ai/index.js';
