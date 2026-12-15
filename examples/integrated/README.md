# integrated — Rust core + Lua script VM + PixiJS, in the browser

The phase-1 engine assembled end to end: a **Rust** deterministic world hosts a **Lua 5.4** script
VM and is rendered by **PixiJS**, all running in a real browser. The script drives gameplay
(it reads body velocities and increases them), Rust owns the simulation, PixiJS owns the pixels.

```
┌──────────────────────────── one wasm module (Rust, wasm32-wasip1) ───────────────────────────┐
│  World (Rust): bodies[x, vx, tint]                                                            │
│    tick(dt): move bodies (Rust) ──► call Lua update(dt) (Lua)                                 │
│    load_script(src), body_x/y/tint/count(), out_ptr/out_len                                   │
│  Lua 5.4 VM (vendored C): update(dt) calls get_vx/set_vx/body_count host fns                 │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
        ▲ reads body_x/body_tint each frame                     │ load_script, tick
        │                                                        ▼
   PixiJS (JS)  ◄──────────── main.mjs (fixed-timestep loop) ── WebAssembly + miniWasi
```

## Why this shape
- **Rust core + script VM in ONE wasm module**: Lua is pure C, so it links into the same module as
  the Rust core — no cross-module calls. (Luau/C++ would need an exception runtime; see §11.)
- **JS supplies a tiny WASI** (`wasi-mini.mjs`): only clock/random/environ/fd basics, all
  non-blocking. We do NOT use the heavy `browser_wasi_shim` because its `poll_oneoff` busy-loops and
  stalls the main thread. The minimal shim is ~80 lines and covers exactly what Lua's init touches.
- **Renderer is a swappable adapter** (PixiJS now; OGL/wgpu later) — same philosophy as `pixi-2d`.

## Build & run
```sh
# build the module (wasi-sdk sysroot + system clang21 for the vendored C)
CC_wasm32_wasip1="clang --target=wasm32-wasi --sysroot=/opt/wasi-sdk-25.0-x86_64-linux/share/wasi-sysroot" \
AR_wasm32_wasip1=/usr/lib/llvm-21/bin/llvm-ar \
RUSTFLAGS="-L /opt/wasi-sdk-25.0-x86_64-linux/share/wasi-sysroot/lib/wasm32-wasip1" \
cargo build --target wasm32-wasip1 --release
cp target/wasm32-wasip1/release/integrated.wasm .
# vendor deps (not committed): pixi.js ESM + esbuild the minimal shim is local, no bundle needed
npm install pixi.js@8 && cp node_modules/pixi.js/dist/pixi.min.mjs vendor/pixi.js
python3 -m http.server 8080    # open http://localhost:8080/
```

## Verified (real headless Chrome via selenium standalone)
Loaded the page, waited, read `window.__engine`:
```
{ ready:true, scriptOk:true, count:3, wasm:true }   canvas 640px
HUD: frames=239 bodies=3 script_ok=true
```
Screenshot shows the three bodies moving, driven by the Lua `update(dt)` hook.

## Files
- `src/lib.rs` — Rust world + Lua VM, exported C ABI (`load_script`, `tick`, `body_*`, `out_*`).
- `wasi-mini.mjs` — minimal non-blocking WASI preview1 imports.
- `main.mjs` — boot PixiJS, instantiate wasm, load the Lua script, fixed-timestep loop, draw.
- `index.html` — page + import map (`pixi.js` → vendor).
- `verify_selenium.py` — headless check (window.__engine + screenshot).

## Notes / next
- The Lua script is inlined in `main.mjs` here; a real build loads it from the editor document.
- For a production browser build without any WASI shim, compile Lua for `wasm32-unknown-unknown`
  with a minimal libc — the boundary stays identical. WASI-shim path is fine for phase 1.
