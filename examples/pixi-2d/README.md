# pixi-2d — 2D-first proof (Rust core + PixiJS)

The engine core is **Rust** (compiled to wasm). The renderer is **PixiJS**, a mature 2D JS
library, called through a single wasm-bindgen boundary (`createRenderer` / `drawSprite` /
`drawnCount`). Rust owns game state and decisions; PixiJS owns pixels.

This is path B in `docs/architecture.md` §2a, realized for 2D.

## What you see

Three sprites moving horizontally at different speeds, wrapping at the stage edge. The HUD shows
`tick=<N> (Rust) draws=<M>` — the tick is advanced by the Rust simulation on a fixed 1/60s step;
each tick the Rust core calls `drawSprite` three times.

## Build & run

```sh
# 0. fetch the PixiJS ESM bundle into vendor/ (not committed — it's a pinned dependency)
npm install pixi.js@8
mkdir -p vendor && cp node_modules/pixi.js/dist/pixi.min.mjs vendor/pixi.js

# 1. build the Rust core to wasm and generate JS bindings
cargo build --release --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir pkg \
  target/wasm32-unknown-unknown/release/pixi_2d.wasm

# 2. serve statically (any static server; here python)
python3 -m http.server 8080

# 3. open http://localhost:8080/  — needs a browser with WebGL
```

`index.html` maps the bare specifier `pixi.js` to `./vendor/pixi.js` via an import map, so
`renderer.mjs` can `import * as PIXI from 'pixi.js'` with no bundler. `vendor/` and `pkg/` are
build artifacts (gitignored); `package.json` pins `pixi.js@8`.

## Files

- `src/lib.rs` — the Rust core (`Game`): deterministic tick + draw-call emission.
- `renderer.mjs` — the PixiJS adapter; exposes the three globals the Rust side calls.
- `main.js` — browser entry: boots Pixi, inits wasm, runs the fixed-timestep loop.
- `index.html` — page + import map.
- `verify_selenium.py` — headless-browser check (see below).

## How it's verified (no bundler, real browser)

`verify_selenium.py` drives a real headless Chrome (selenium standalone, W3C WebDriver HTTP API)
against the running page: it waits, then reads `window.__engine` and asserts `tick` > 0,
`drawn` > 0, and a `<canvas>` exists, and saves a screenshot. Latest run:
`tick=182, draws=549, canvas=640px` → **PASS**. The screenshot shows the three moving sprites
with the Rust-driven HUD.

Swapping PixiJS for OGL (3D) or another lib changes only `renderer.mjs`; the Rust core does not
change — that is the point of the boundary.
