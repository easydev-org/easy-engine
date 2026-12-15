# Legacy (archived reference) — Rust / wasm / native PoCs

These are **archived reference implementations**, kept for history and to prove the original
"one deterministic core, many hosts" idea. They are **not** part of the shipped engine and are not
developed further. The shipped, primary engine is [`engine-ts/`](../engine-ts) (browser-native
TypeScript + PixiJS).

CI still builds and tests these so they don't silently rot, but treat them as read-only.

| Path | What it was | Status |
|---|---|---|
| [`crates/engine-core/`](../crates/engine-core) | deterministic `no_std`-friendly sim core (Rust) | archived reference |
| [`examples/integrated/`](../examples/integrated) | wasm host + browser platformer using engine-core | archived reference |
| [`examples/lua-script/`](../examples/lua-script) | Lua-in-wasm scripting PoC | archived reference |
| [`examples/pixi-2d/`](../examples/pixi-2d) | early PixiJS render PoC | archived reference (superseded by engine-ts) |
| [`examples/min-web/`](../examples/min-web) | minimal wasm render bootstrap | archived reference |
| [`examples/desktop-smoke/`](../examples/desktop-smoke) | native desktop host proof (engine-core) | archived reference |

## Why archived

`engine-ts` renders through PixiJS in the same runtime as the game logic (no marshaling, full type
checking), which proved to be the right fit for UI-heavy 2D games (card games, editors, menus). The Rust
core remains interesting for deterministic/headless simulation, but that is not the product path, so it
lives here as reference rather than as a co-equal target.

See [`docs/architecture.md`](../docs/architecture.md) §32–33 for the language/architecture decision.
