# integrated — scene DSL + ECS + Lua + PixiJS, in the browser

The phase-1 engine assembled end to end with the **scene DSL**: a `.scene` file (declarative Lua
data) declares prefabs and entities; Rust's `engine_core` ECS spawns them; each entity's `Script`
component runs Lua `update(e, dt)` per tick; PixiJS draws the world. All in one wasm module, in a
real browser.

```
level1.scene (declarative Lua data: prefab/entity/scene + inline Script{} bodies)
        │  load_scene (Rust, via mLua sandbox)
        ▼
engine_core::World  ── entities × {Transform, Sprite, Script} (component storage)
        │  tick(dt): Rust integrates transforms ─► each Script.update(e,dt) in Lua ─► tick++
        ▼
body_x/y/w/h/tint(i)  ──►  PixiJS draws each entity (fixed 1/60 timestep)
```

## The scene DSL (option A: declarative Lua data)
Valid Lua; `prefab`/`entity`/`scene` are plain calls; `from = "Prefab"` inherits components. See
`level1.scene`:
```lua
prefab("Coin", {
  Sprite = { texture = "coin", tint = 16740419, w = 32, h = 32 },
  Script = { update = [[ if get_vx(e) == 0 then set_vx(e, 40) end ]] },
})
scene("level1", function()
  entity("player", {
    Transform = { x = 100, y = 200, vx = 60 },
    Sprite = { texture = "hero", tint = 16734815, w = 36, h = 36 },
    Script = { update = [[ set_vx(e, get_vx(e) + dt * 30) ]] },  -- accelerate
  })
  entity("coin1", { from = "Coin", Transform = { x = 320, y = 120 } })
  entity("coin2", { from = "Coin", Transform = { x = 420, y = 300 } })
end)
```
**Script attach = a `Script` component** with an inline `update` body (compiled per entity) calling
host fns `get_x/get_vx/set_vx`. `prefab` + `from` gives reuse with field overrides.

## Component model
`Entity` = u32 id; components are pure data (`Transform`, `Sprite`, `Script`) in sparse storage;
systems run in fixed order (Rust integrates transforms; Lua runs script hooks). See
`docs/architecture.md` §12.

## WASI
Lua is pure C, linked into the same wasm module as the Rust core. We supply a **minimal
non-blocking WASI** (`wasi-mini.mjs`) — NOT `browser_wasi_shim` (its `poll_oneoff` busy-loops and
stalls the main thread). Also note: `thread_local!` under wasip1's std hung on init here, so the
Lua/world statics use plain `static mut` (sound: single-threaded wasm).

## Verified
- Node: `load_scene=3, count=3`; ticks show the player accelerating (x: 101→101.9→102.9→103.9) and
  coins drifting — the Lua scripts drive velocities, Rust integrates.
- Real headless Chrome (selenium): `window.__engine = { ready:true, scriptOk:true, count:3 }`,
  HUD `frames=240 bodies=3 script_ok=true`; screenshot shows 3 entities from the `.scene`.

## Files
- `level1.scene` — the scene DSL (data + inline scripts).
- `src/lib.rs` — Rust: `load_scene` (DSL→ECS), `tick`, `body_*`, `out_*`; mLua for DSL + scripts.
- `wasi-mini.mjs` — minimal non-blocking WASI.
- `main.mjs` — instantiate wasm, `load_scene`, fixed-timestep loop, draw with PixiJS.
- `index.html`, `verify_selenium.py`.
