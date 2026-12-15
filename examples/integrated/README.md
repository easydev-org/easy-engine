# integrated — live scene editor (scene DSL → ECS → Lua → PixiJS, in the browser)

Edit the `.scene` (declarative Lua data) in a textarea, press **Reload scene** (or Ctrl/Cmd+Enter),
and the world rebuilds instantly: `load_scene` re-parses the Lua, resets `engine_core::World`,
rebuilds the Lua VM, and the renderer re-creates sprites. This is the **"edit on a phone" seed** —
no 3D dragging, just text + one button, which is exactly what works on a small touch screen.

```
┌─ canvas (PixiJS) : entities drawn from the live world ────────────────────┐
├─ [ Reload scene ]  loaded N entities     ← edit text, tap to re-parse ────┤
├─ <textarea> : the .scene Lua (prefab/entity/scene + inline Script{}) ─────┤
└──────────────────────────────────────────────────────────────────────────┘
```

## Pipeline (one wasm module)
`.scene` Lua text → `load_scene` (mLua sandbox; prefabs expand) → `engine_core::World`
(entities × {Transform, Sprite, Script}) → `tick(dt)` (Rust integrates, Lua runs each
`Script.update(e,dt)`) → `body_*` → PixiJS draws. Renderer and script VM stay swappable adapters.

## Component model & DSL
`Entity` = u32; components are pure data; systems in fixed order. `prefab(...)` + `from="Prefab"`
reuse with overrides; **Script attach = a `Script` component** with an inline `update` body calling
host fns `get_x/get_vx/set_vx`. See `docs/architecture.md` §12.

## WASI notes
Lua (pure C) is linked into the same wasm module as the Rust core; a **minimal non-blocking WASI**
(`wasi-mini.mjs`) is supplied by JS — not `browser_wasi_shim` (its `poll_oneoff` busy-loops). Statics
use `static mut` (not `thread_local!`, which hung under wasip1 std); sound due to single-threaded wasm.

## Build & run
```sh
CC_wasm32_wasip1="clang --target=wasm32-wasi --sysroot=/opt/wasi-sdk-25.0-x86_64-linux/share/wasi-sysroot" \
AR_wasm32_wasip1=/usr/lib/llvm-21/bin/llvm-ar \
RUSTFLAGS="-L /opt/wasi-sdk-25.0-x86_64-linux/share/wasi-sysroot/lib/wasm32-wasip1" \
cargo build --target wasm32-wasip1 --release
cp target/wasm32-wasip1/release/integrated.wasm .
npm install pixi.js@8 && mkdir -p vendor && cp node_modules/pixi.js/dist/pixi.min.mjs vendor/pixi.js
python3 -m http.server 8080   # open http://localhost:8080/
```

## Verified (real headless Chrome)
- Load → `__lastLoad = {ok:true, count:3}` (shipped level1.scene).
- Programmatically replace the textarea with a 5-entity scene + click Reload →
  `__lastLoad = {ok:true, count:5}`, HUD `entities=5`. Screenshot shows the editor: canvas with 5
  entities, the source textarea, "Reload scene", "loaded 5 entities".

## Files
- `level1.scene` — the shipped scene (data + inline scripts).
- `src/lib.rs` — Rust: `load_scene` (DSL→ECS, resets world+OUT), `tick`, `body_*`, `out_*`; mLua.
- `wasi-mini.mjs` — minimal non-blocking WASI.
- `main.mjs` — instantiate, seed textarea, Reload handler, fixed-timestep loop, PixiJS draw.
- `index.html` — editor layout (canvas + toolbar + textarea).
- `verify_editor.py` — headless check (edit + reload + count change), `verify_selenium.py` — load check.
- `min-web/`, `pixi-2d/`, `lua-script/` — earlier incremental proofs (boundary, render, script tier).
