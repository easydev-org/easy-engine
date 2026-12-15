# integrated — live editor, real sprite atlas, collaborative document

The phase-1 engine assembled end to end: a **Rust ECS core + Lua scripts** in one wasm module,
a **real sprite atlas**, a **scene DSL**, and a **collaborative document model** over HTTP+SSE —
edited from a plain textarea (phone-friendly).

```
┌─ canvas (PixiJS, real atlas sprites) ─────────────────────────────────────┐
├─ [ Reload scene ]  loaded N entities (remote)   doc=vK   ← save / sync ───┤
├─ <textarea> : the .scene Lua (prefab/entity/scene + Script{}) ────────────┤
└───────────────────────────────────────────────────────────────────────────┘
        ▲ GET/POST /doc + SSE /events                │ load_scene / tick
        │ (server-side document)                      ▼
   doc-server.cjs (:8090)                     wasm (Rust ECS + Lua) → body_* → PixiJS
```

## Pieces
- **Scene DSL** (`level1.scene`): declarative Lua data; `prefab`/`entity`/`scene` are calls;
  `from="Prefab"` inherits; **Script attach = a `Script` component** with inline `update(e,dt)`.
- **Component model** (`engine-core`): Entity ids + pure-data components (Transform/Sprite/Script),
  deterministic `tick`. (§12)
- **Asset pipeline** (`gen-atlas.cjs` → `assets/atlas.png` + `atlas.json`): real PNG atlas, zero
  deps; textures referenced by name; renderer maps name→frame. (§13.1)
- **Collaborative document** (`doc-server.cjs`): `GET/POST /doc` + SSE `/events`; thin clients pull,
  save, and reload on remote change. Last-write-wins per doc. (§13.2)

## Build & run
```sh
# 1. wasm (wasi-sdk sysroot + system clang21 for the vendored Lua C)
CC_wasm32_wasip1="clang --target=wasm32-wasi --sysroot=/opt/wasi-sdk-25.0-x86_64-linux/share/wasi-sysroot" \
AR_wasm32_wasip1=/usr/lib/llvm-21/bin/llvm-ar \
RUSTFLAGS="-L /opt/wasi-sdk-25.0-x86_64-linux/share/wasi-sysroot/lib/wasm32-wasip1" \
cargo build --target wasm32-wasip1 --release && cp target/wasm32-wasip1/release/integrated.wasm .
# 2. atlas
node gen-atlas.cjs assets
# 3. vendor pixi + shim
npm install pixi.js@8 && mkdir -p vendor && cp node_modules/pixi.js/dist/pixi.min.mjs vendor/pixi.js
# 4. doc server + static editor
node doc-server.cjs &                 # :8090
python3 -m http.server 8080 &         # :8080  (open http://localhost:8080/)
```

## Verified (real headless Chrome)
- 6-entity scene renders **real atlas sprites** (hero/coin/gem/crate/slime).
- Live reload: edit textarea → Reload → world rebuilds (3↔5↔7 entities across edits).
- **Collaboration**: two sessions; A edits to 7 entities + saves; B receives it over SSE and reloads
  to 7; a fresh session pulls `{version:2, 7 entities}`. HUD `entities=7 doc=v2`, "loaded 7 entities
  (remote)".

## Notes
- Statics use `static mut` (not `thread_local!`, which hung under wasip1 std); sound: single-threaded.
- Minimal non-blocking WASI (`wasi-mini.mjs`), not `browser_wasi_shim` (its `poll_oneoff` busy-loops).
- Deployment: static `:8080` (svc `pixi-2d`), doc `:8090` (svc `easy-doc`), via caddy.
