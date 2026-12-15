# engine-ts

A lightweight, **browser-native** 2D game engine in TypeScript, rendered with PixiJS. Game logic and
rendering share one runtime, so there is **no data marshaling** between a script layer and the
renderer — the same objects that hold game state are the ones drawn.

This is the recommended engine for **UI-heavy / 2D games** (card games, puzzle, strategy, menus).
The Rust `engine-core` crate remains available for deterministic simulation (platformer physics,
replays, server-parity) but is optional.

## Why TypeScript (vs Lua / GDScript)

- **Same runtime as PixiJS** → zero marshal, hot reload, no third language.
- **Static types + editor tooling** for free (completion, refactor, go-to-definition).
- GDScript is Godot-only (no standalone browser/wasm runtime). Lua needs a wasm host, a marshal
  layer, and loses type checking. See `docs/architecture.md` §32 for the full decision.

## Module map (`src/`)

| File | Responsibility |
|---|---|
| `types.ts` | Vec2/Rect, `clamp`/`lerp`/`dist`, `Ease` functions. |
| `ecs.ts` | Typed `World` + `Entity` (transform/sprite/text/tags/data), `sprite()`/`text()` helpers. |
| `tween.ts` | `Tweens` — `to`/`prop`/`delay` with easing, cancellable. |
| `input.ts` | `Input` — pointer (down/up/pressed/dragging/start), keyboard, world-space hit-test, `canvasEl`. |
| `ui.ts` | Pure layout helpers: `layoutRow`/`columns`/`anchored`/`inset`. |
| `render.ts` | PixiJS bridge: one display per entity, rounded-rect/circle shapes, sprites, text, rot, alpha, z-sort. The only module that touches Pixi. |
| `game.ts` | `Game` lifecycle: fixed-step update, tween tick, renderer sync, `hitTestPoint`. Update/render are try/catch'd so one bad frame can't freeze the loop. |
| `audio.ts` | `Sfx` — WebAudio synth SFX (no asset files), unlocked on first gesture. |
| `scene.ts` | `serialize`/`deserialize` (JSON round-trip, optional `excludeTag`/`keepTag`). |
| `save.ts` | Versioned save/load: `SaveManager`, `migrate`, `MemoryStorage`/localStorage. |
| `bindings.ts` | Remappable key->action `KeyBindings` (runtime rebind + JSON round-trip). |
| `logic.ts` | Pure frame-loop math: `accumulatorSteps`/`advanceFrame`/`runStepLoop`/`fitScale`. |
| `ui-kit.ts` | `Ui` immediate-mode widgets: button, panel, bar/hpBar, slider, checkbox, dropdown, textInput (DOM overlay), toast, modal. |
| `cardrules.ts` | Pure card-battle rules (no Pixi/DOM) — deck, mana, attack, spells, turns, winner. Unit-tested. |
| `cardbattle.ts` | A full Hearthstone-style duel (the flagship demo), built on `cardrules`. |
| `editor.ts` | Visual scene editor. |
| `ui-demo.ts` | UI-kit showcase. |
| `player.ts` | Scene player: loads a scene JSON (exported by the editor) and runs it. Closes the editor->play loop. |

## Quick start

```ts
import { Game, Ease } from './engine/index.js';
import { sprite, text } from './engine/ecs.js';

const game = await Game.create({ width: 640, height: 480, background: '#0b0e11' });
game.mount(document.getElementById('stage')!);

const hero = game.world.spawn({ name: 'hero' });
hero.transform.pos = { x: 320, y: 240 };
hero.sprite = sprite({ w: 64, h: 64, tint: 0x6f9f5f, radius: 32 }); // a circle
hero.text = text('Hero', { size: 14, color: 0xffffff, z: 1 });

game.start({
  update: (dt) => {
    hero.transform.pos.x += game.input.key('right') ? 120 * dt : 0;
    hero.transform.pos.x -= game.input.key('left') ? 120 * dt : 0;
  },
  hitTest: (x, y) => game.hitTestPoint(x, y),
});
```

## Build & test

```bash
npm install
npm run typecheck          # tsc --noEmit
npm run build              # emit to dist/
npm test                   # node:test over the pure modules (40 tests)
npm run ci                 # typecheck + build + test
```

The browser demos load `dist/*.js` + a vendored `pixi.mjs` via an import map — no bundler needed.

## Demos

- `index.html` → card battle (`cardbattle.ts`)
- `editor.html` → visual scene editor (`editor.ts`)
- `ui-demo.html` → UI kit showcase (`ui-demo.ts`)
- `player.html?scene=scene.json` → scene player (`player.ts`)

## Stability contract

Stable public API (semver-minor changes backward compatible): `ecs` (`World`/`Entity`/`sprite`/`text`),
`scene` (`serialize`/`deserialize`), `tween` (`Tweens`), `input` (`Input`), `ui-kit` (`Ui` + widgets),
`game` (`Game` incl. `fitStage`/`watchResize`), `logic` (`accumulatorSteps`/`advanceFrame`/`runStepLoop`/
`fitScale`), `audio` (`Sfx`). The demo files (`cardbattle`/`editor`/`player`/`ui-demo`) are examples, not
API. Resize: mount the stage wrapper and call `game.watchResize(stage)`; it fits the canvas to the viewport
on resize/orientationchange. Persistence: `save.ts` SaveManager stores a versioned envelope to localStorage (or a MemoryStorage shim) with
`migrate()` for format upgrades. This API is guarded by a public-surface snapshot test
(`test/api-surface.json`); run `node e2e/update-api-surface.mjs` after an intentional API change.

## Platform scope

engine-ts is **browser-native** (renders via PixiJS/WebGL), so it targets the **web plus any WebView**
(Electron / Tauri / Android WebView / Capacitor). The repo's native-desktop/Android-from-one-project
vision is served by the Rust `engine-core` (see `docs/architecture.md`); engine-ts is deliberately not a
native/NDK host. Production bundles ship with external source maps (`npm run bundle` -> `app.js` +
`app.js.map`).

## Notes / limits

- Rendering is PixiJS (WebGL/WebGPU). The engine is a thin data + lifecycle layer over it.
- Determinism/replay is not a goal here; use `engine-core` if you need it.

<!-- PR verification: exercises pull_request CI trigger + perf-trend independence from main cache -->
