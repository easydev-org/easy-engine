# easy-engine

A lightweight **2D game engine** with two build targets in one repo:

- **`engine-ts/` — the shipped engine (primary).** Browser-native TypeScript + PixiJS. Typed ECS,
  tween, drag input, UI widget kit, scene serialization, visual editor and a playable card-battle game.
  Renders in the same runtime as the game logic (no marshaling), ships as minified self-contained
  bundles with source maps. This is what the demos and the live product use.
- **`crates/engine-core/` — a supported second target (deterministic sim).** A small `no_std`-friendly
  Rust core used where a headless/deterministic simulation is wanted (the platformer example). It is
  **not** the path for UI-heavy games; those use `engine-ts`.

See [`docs/architecture.md`](docs/architecture.md) for the design and the language decision (why
TypeScript for the shipped engine).

## Live demos (engine-ts)

Open `examples/ts-engine-index.html` for the index, or directly:

- `examples/ts-cardgame/index.html` — card battle (drag-to-play, AI, audio, animation)
- `examples/ts-editor/editor.html` — visual scene editor (place/drag/inspector/undo/import/export)
- `examples/ts-uikit/ui-demo.html` — UI kit (buttons, bars, slider, checkbox, dropdown, text input, modal)
- `examples/ts-player/player.html` — scene player (loads editor-exported JSON)

Each also ships a minified production build under `examples/ts-*-prod/` (with `.map` source maps).

## engine-ts: build, test, bundle

```bash
cd engine-ts
npm install
npm run ci:full     # typecheck + build + 71 unit tests + build-demos + bundle + source-map validation + e2e
npm test            # unit tests only
npm run e2e         # headless-Chromium smoke test over dev + prod bundles
npm run bundle      # esbuild minified, self-contained builds + source maps
# See engine-ts/CHANGELOG.md for versioning + API-change policy (SemVer, enforced by an API snapshot test).
```

No bundler is needed to develop (demos use import maps + a vendored `pixi.mjs`); `bundle.sh` produces
the production build.

## Rust core (legacy / archived reference)

The Rust `engine-core` and its wasm/native examples (`integrated`, `lua-script`, `pixi-2d`, `min-web`,
`desktop-smoke`) are **archived reference** — kept for history, still built/tested in CI so they don't
rot, but not developed further. See [`legacy/README.md`](legacy/README.md).

```bash
cargo test -p engine-core          # deterministic sim core tests (archived reference)
cd examples/integrated && cargo test --lib
```

## Layout

```
engine-ts/            # the shipped engine (TypeScript + PixiJS) + demos that use it
  src/                #   types/ecs/tween/input/ui/render/game/audio/scene/ui-kit/logic + games
  test/               #   node:test unit tests
  e2e/                #   Playwright smoke + source-map validation
  bundle.sh           #   esbuild production bundles
  build-demos.sh      #   assemble examples/ from src
crates/engine-core/   # deterministic sim core (second target, Rust)
examples/
  ts-*/               # engine-ts demos (dev + *-prod minified)
  integrated/         # Rust platformer example (engine-core)
  lua-script/ pixi-2d/ min-web/  # engine-core PoCs (historical, documented)
  desktop-smoke/      # native host proof for engine-core
docs/architecture.md
```
