# easy-engine — architecture

## 0. Product in one sentence

A lightweight game engine whose **editor is a web app**, whose **projects are editable from a
phone**, and whose **build target is wasm-native**, shipping one project to **web / desktop /
Android**.

## 1. The four hard requirements → four structural decisions

| Requirement | Decision |
|---|---|
| Web editing | Editor + game runtime are **one wasm module**; the browser is the primary host. |
| Phone remote-editing | Editing is a **server-side document model**; the phone is just another thin client (no native app required). |
| wasm-native build | The **simulation core is `no_std` + deterministic** and compiles to `wasm32` *and* native from one source. |
| Publish web/desktop/Android | **One core, three thin platform hosts** (web / winit+wgpu / NativeActivity+wgpu). |

## 2. Why "Rust + wasm"?  (the language/toolchain decision)

The question: is **Rust + wasm** the right stack, or should the engine language be something else?

### Verdict: Rust for the engine + toolchain; the *game scripting* layer is a separate, later choice.

Split the two languages people conflate:

1. **Engine implementation language** — the renderer, ECS, asset pipeline, editor host.
2. **Game scripting language** — what a *game designer* writes.

For **(1)** Rust is the strongest fit, and the reason is precisely our wasm-native requirement:

- **One source → web + desktop + Android.** `wgpu` is the only mature GPU abstraction that targets
  WebGPU in the browser **and** Vulkan/Metal/DX12 natively, and it is a Rust library. `winit`
  covers desktop windows and `android-activity`/NativeActivity covers Android. So the *same*
  renderer code ships to all three releases. (Verified in the wild: `chad`, `wgpu-example`,
  Bevy all run desktop+web+Android off one codebase.)
- **wasm output is first-class.** `wasm32-unknown-unknown` + `wasm-bindgen` is the most mature
  wasm toolchain that exists. Our PoC already compiles the core to `wasm32` with no host crutches.
- **Determinism is enforceable.** Rust's integer/float semantics are fixed; a `no_std` core has no
  ambient OS/clock/RNG, so replay/rollback and "editor previews exactly what ships" are achievable.
- **Memory safety without a GC** matters for a game loop and for a 60 fps wasm budget.

Rust loses on **iteration speed for designers** and **engine-programmer onboarding** (vs C#/TS).
That is the *scripting* layer's job, not the engine's.

### Why the game-scripting layer is a separate decision

| Option | Web editor cost | Runs in wasm | Designer ergonomics | Note |
|---|---|---|---|---|
| **Rust as game DSL** (hot-reload compiled wasm) | high (compile in wasm is heavy) | ✅ | low | good for "no scripting layer" MVP |
| **Luau / Lua** | low | ✅ (tiny VM) | high | Roblox-proven; great phone/web fit |
| **TypeScript/JS** | lowest | ✅ (native to browser) | highest | but GC + sandbox cost; not deterministic-by-default |
| **Custom easy-lang dialect** | medium | ✅ (we own the IR) | medium | ties us to easy-lang (see §3 — we are *not*) |

**Recommendation:** start with **Rust-as-game-DSL** (ship compiled wasm modules) to keep the MVP
single-language and deterministic; add a **Luau** scripting tier once the runtime is stable. Avoid
making the engine depend on easy-lang — easy-engine is independent by requirement.

### Is wasm-native actually enough for "releases"?

Yes, with one caveat to plan for:

- **Web release** = the wasm module + a tiny JS/TS loader. Native to the platform. ✅
- **Desktop release** = the *same* Rust core linked natively (not wasm) — we compile `engine-core`
  for the host triple. This is why the core is platform-free and builds for `x86_64/aarch64`
  natives too (proven in the PoC). ✅
- **Android release** = `engine-core` + `engine-android` (NativeActivity + wgpu/Vulkan) packaged as
  an APK. Android is the *most* fragile target (Vulkan-only, activity lifecycle, driver variance),
  so it is a thin host with its own CI lane, not a special engine. ⚠️ plan extra time.
- **Caveat — WebGPU reach:** WebGPU is ~88% global and *partial* on Safari/iOS (26+). We must keep
  a **WebGL2 fallback path** in the web host (`wgpu` supports it) or we lose older iOS/Android
  browsers — which directly hurts the "phone editing" promise. This is a real requirement, not an
  afterthought.

## 3. Crate layout (one core, three thin hosts)

```
engine-core      no_std deterministic sim: ECS, fixed timestep, scene, replay log
   │             (compiles to wasm32 / x86_64 / aarch64; no GPU, no OS — the PoC)
   ├── engine-render-web    three.js adapter (phase 1; ~164KB gz, WebGL2)
   ├── engine-render-wgpu   wgpu renderer (phase 2; desktop+android)
   ├── engine-assets   asset pipeline (images/audio/atlases), content-addressed
   ├── engine-web      wasm-bindgen host: canvas, input, asset fetch, editor bridge
   ├── engine-native   winit + wgpu desktop host
   ├── engine-android  NativeActivity + wgpu/Vulkan host
   └── editor          the web editor UI (scene tree, inspector, asset panel, preview)
```

Rule: **dependencies point down to `engine-core` only.** Renderers are *interchangeable adapters*
over the same core — this is why web (three.js) and native (wgpu) can differ without touching game
logic.

## 2a. The chosen split: **Rust core + lightweight JS render library** (path B)

Decision (settled): the **engine is Rust**; the **renderer is a mature JS library** the Rust
core calls. Do not confuse "the render layer is a JS library" with "the engine is JS" — it is not.

Three layers, who owns what:

| Layer | Owner | Language |
|---|---|---|
| Simulation (logic, physics, ECS, scene, scheduling) | engine | **Rust → wasm** |
| Render (turn draw calls into GPU calls) | a **library** (PixiJS/OGL/…) | JS (+ its own WebGL/WebGPU) |
| Editor UI (panels, drag, inspector) | editor | wasm + DOM |

Why path B over "all-Rust wgpu in the browser": the browser's wasm binary for an all-Rust engine
is multi-MB with ~1s first frame (measured: Rust+wgpu 1–6 MB, ~1s; three.js-class JS 160–240 KB,
80–160 ms). For "edit from a phone" (slow links, weak devices) the JS-library path wins on
size and first frame. Precedent: a 2026 Rust game ships three.js in the browser and wgpu natively,
over one shared Rust core — exactly this shape.

**The boundary is proven, not assumed.** `examples/min-web/` is a working end-to-end proof:
the Rust core (wasm) computes positions and calls `drawSprite(x, y, tint)` on a JS renderer via
wasm-bindgen; 60 steps produce 60 render calls with the position reaching exactly 60.000.
Run it: `cargo build --release --target wasm32-unknown-unknown && wasm-bindgen --target nodejs
--out-dir pkg … && node run.js` → PASS. Swapping the mock renderer for PixiJS/OGL does not touch
the Rust side; it only changes which JS `drawSprite` exists.

Native hosts (phase 2) use **wgpu** instead — the Rust core is unchanged; only the render adapter
differs. This is the whole point of keeping the renderer a swappable adapter (§3a).

## 3a. GPU: reuse a mature library — and *which* one depends on the target

**Short answer:** yes, do not write a renderer from scratch. But the right "mature library" is
**not the same on web and native**, and picking one library for both is the wrong fight for a
lightweight engine.

### The evidence (measured, not guessed)

Real numbers from published Rust/wasm engine benchmarks and a shipping game (2026):

| Build (same scene) | Download (Brotli) | First frame | Notes |
|---|---:|---:|---|
| **three.js** r187 WebGL2 | **~164 KB** | 81 ms | scene graph + loaders included |
| **three.js** r187 WebGPU | ~242 KB | 156 ms | +TSL node materials |
| Babylon.js WebGL2 | ~319 KB | 149 ms | |
| PlayCanvas | ~485 KB | 169 ms | |
| **Rust + wgpu (wasm)** engine | **~1–6 MB** | 0.8–1.4 s | whole engine in the wasm binary |
| Godot (WebGL2 export) | ~6.8 MB | 1430 ms | |
| Bevy (wasm) | ~4.3 MB | ~800 ms | |

Frame-rate (1024 cubes, unthrottled): three.js 30 fps, **wgpu-wasm 930 fps**. So wgpu-wasm is far
*faster* per-draw but pays a **multi-MB binary + slow cold start**; three.js starts in ~80 ms but
bogs down on many draw calls (the JS↔wasm→GPU upload path is the bottleneck, not the GPU).

### The decision that follows: split web rendering from native rendering

This is exactly what a real 2026 Rust game did (Loot Hole, shipped to 8 platforms):

> *"three.js draws it in the browser; wgpu draws it everywhere else. The Rust core … runs on eight
> platforms."* Browser build ≈1.1 MB compressed before first frame; the native builds use wgpu.

So:

- **Web host (`engine-web`)** → **three.js** (WebGL2 by default, WebGPU opt-in). Reasons: ~164 KB
  gz vs multi-MB, ~80 ms first frame (critical for *phone editing* on slow links), glTF loader,
  and it is the most battle-tested web 3D path that exists. The engine core stays Rust/wasm; the
  renderer is a thin adapter over three.js.
- **Native hosts (`engine-native`, `engine-android`)** → **wgpu** (Rust, one renderer for
  Vulkan/Metal/DX12). This is where the multi-MB binary and cold start cost nothing.
- **Do NOT** try to share one renderer across web and native in phase 1. The Loot Hole team tried
  Rust+wgpu-in-browser and it was 1+ second slower to first frame than three.js on a cheap phone.

**Phase-1 scope (web + wasm only):** ship the **three.js** renderer. wgpu native is phase 2. This
means `engine-render` is not a single crate yet — it is `engine-render-web` (three.js adapter) now,
`engine-render-wgpu` later. The deterministic `engine-core` is shared by both, so the split is
cheap.

**WebGL2 vs WebGPU:** start on **WebGL2** (broadest reach incl. older iOS/Android — required for
"edit from a phone"), structure the adapter so a WebGPU path is additive. WebGPU on Safari/iOS is
still partial in 2026; betting phone reach on it is premature.

## 3b. Modeling / scene format: use **glTF 2.0** as the interchange and authoring format

**Short answer:** glTF 2.0 (`.glb`) is the model/scene interchange — not three.js's runtime objects
and not a custom format. three.js *consumes* glTF via `GLTFLoader`; the deterministic core treats
the glTF as **data**, so the same scene loads on web and (later) native.

Why glTF over alternatives:

- **It is the industry interchange** (Khronos standard; "the JPEG of 3D"). Blender/Godot/Unity/UE
  export it; every web engine loads it. We don't invent a format and don't lock designers to us.
- **three.js has a first-class `GLTFLoader`**; using glTF keeps the web renderer a thin adapter.
- **It is data, not code** — a `.glb` is a glTF-JSON + binary buffer. The Rust core can parse the
  scene graph (nodes, transforms, meshes, materials, animations, skins) with a mature Rust crate
  (`gltf`) independently of the renderer. Same asset → web three.js *and* native wgpu.
- **Editable and diffable**: JSON + binary buffers; the editor's document model stores *references*
  to glTF assets plus its own scene/entity data, and can regenerate `.glb` on export.

What glTF is **not** (and what we own):

- It is a **transmission/asset** format, not a live scene-graph or a game-save format. The editor's
  **document model** (entities, components, scripts, prefabs, links) is **ours** (see §4). glTF is
  how *meshes/materials/animations* enter and leave the engine; the game logic and scene wiring do
  not live in glTF.
- For a **2D-first** lightweight engine (likely the right MVP!), the equivalent is **sprites +
  atlases (TexturePacker JSON/`.atlas`)**, and glTF is overkill. Decide 2D vs 3D *before* committing
  the asset format — this is the single biggest scope fork.

Recommended stack for modeling:

| Need | Use |
|---|---|
| 3D meshes / characters / animation | **glTF 2.0 `.glb`** (author in Blender, too) |
| 2D sprites / tilesets | sprite atlas (`.atlas`/TexturePacker) + own tileset format |
| Scene/world layout (designer data) | **our document model**, exported to glTF/own format |
| Programmatic asset gen (CI, tests) | `@gltf-transform/core` (verified: builds a valid `.glb` in 25 lines) |
| Runtime load, Rust core | `gltf` crate (parse) + renderer uploads buffers |

**Verified in this pod:** `three@0.187.0` installs and imports (WebGLRenderer + GLTFLoader present);
`@gltf-transform/core` builds a valid 496-byte `.glb` from scratch — so the glTF-first pipeline is
mechanically real, not aspirational.

### Phase-1 recommendation

- **Renderer:** three.js (WebGL2) adapter in `engine-web`. **Not** Rust+wgpu in the browser yet.
- **Asset format:** glTF 2.0 `.glb` for 3D; sprite atlas for 2D. Pick 2D-first or 3D-first *now*.
- **Core:** unchanged — deterministic Rust `engine-core`, shared with the future native wgpu host.


## 4. The editor & the "phone remote editing" feature

The non-obvious design that makes phone editing cheap:

- The **project document** (scenes, entities, assets, scripts) is a **server-side model** with a
  stable, patchable representation (CRDT or operation log — pick one before building the editor).
- The **web editor** and the **phone editor** are the *same* wasm editor talking to that model over
  a socket. A phone is not a port; it is a smaller viewport on the same editor.
- **Play-in-editor** runs the *actual* `engine-core` in wasm, so what the designer sees on the phone
  is the same simulation the release ships (determinism, again).

Build-order consequence: the **document model + collab protocol** is a first-class subsystem and
should be designed up front, not bolted on. (This is the single biggest schedule risk.)

## 5. Release pipeline

| Target | Artifact | Tool |
|---|---|---|
| Web | `index.html` + `engine.wasm` + loader | `trunk`/`wasm-bindgen` |
| Desktop | static binary (Win/mac/Linux) | `cargo build --release` (native triple) |
| Android | signed APK | `cargo-apk`/`xbuild` + NDK; NativeActivity, arm64 first |

Each is a CI lane. The core is tested once (host); each host gets a smoke test (headless render +
one simulated second) so releases can't silently rot.

## 6. What the skeleton proves today

- `engine-core` is `no_std`+`alloc`, **deterministic** (fixed-tick test), and compiles unchanged for
  `wasm32-unknown-unknown`, `aarch64-linux-android`, and `x86_64-unknown-none` — the load-bearing
  claim behind "one core, three releases".
- Next: `engine-render` (wgpu triangle on desktop+web) to prove the GPU layer crosses the web
  boundary; then the document model; then the editor.

## 7. Decisions & open questions

**Decided (see 3a/3b):**
- **2D-first.** Phase 1 is a 2D engine. This settles asset format (sprite atlases, not glTF for
  gameplay) and the render library: **PixiJS 8** (2D sprites/UI, strong batching, phone-friendly).
- Renderer = **a lightweight JS library** the Rust core calls (**path B**, see 2a). Web phase 1
  uses **PixiJS**; native phase 2 uses **wgpu**. The Rust core is identical across both; the
  renderer is a swappable adapter. (3D later = add an OGL/wgpu adapter, not a rewrite.)
- Engine = **Rust** throughout. The JS library is only the *render* layer, never game logic.
- Modeling/interchange = **glTF 2.0 `.glb`** for 3D; sprite atlas for 2D.
- Engine core = **Rust, no_std, deterministic**, shared across all targets.

**Still open (settle before real coding):**
1. **Scripting language** (Rust-DSL vs Luau) — designer-facing surface.
2. **Editor document model** (CRDT framework vs custom op-log) — collab + phone editing; biggest
   schedule risk.
3. **Android min API / Vulkan-only** — phase 2, device coverage.

## 10. Scripting layer: Luau (decided) — and its wasm feasibility status

**Decision:** the game-scripting tier is **Luau** (Roblox's Lua dialect). Engine stays Rust; Luau is
how designers write gameplay (`on collide → score += 1`). Rationale: it is the only option that
makes **edit-and-see-it-run in the browser / on a phone** real (no compile step), which is the core
product promise. Rust-as-script (compiling every edit) cannot hot-reload in a browser.

### The real feasibility question: can Luau run inside a browser wasm module?

This is load-bearing and was **tested**, not assumed. Findings so far (in the dev pod):

1. **Host (native) Luau works.** `mlua` 0.12 with `features=["luau","vendored"]` builds and runs on
   x86_64: `luau sum(1..10) = 55`.
2. **`wasm32-unknown-unknown` fails outright.** Luau is C++ and needs a C/C++ runtime (string.h,
   exceptions); `unknown-unknown` has no libc. `mlua` documents that Luau on wasm needs a **WASI C
   runtime**.
3. **`wasm32-wasip1` gets very close:** with the system WASI sysroot (clang 21 + wasi-libc +
   libc++ wasm headers) the *entire Luau C++ sources compile*. The remaining blocker is the C++
   **exception runtime**: `libc++abi.a` for WASI from the distro packages leaves `__cxa_throw` /
   `__cxa_allocate_exception` **undefined** (WASI builds are typically without exceptions), and
   Luau's parser uses `throw`/`try`.

### What this means for the architecture (important)

Browsers do **not** natively run WASI. So "Luau inside the web engine" has two viable shapes, both
of which keep the crate boundary clean:

- **(A) Luau compiled to wasm with a WASI shim.** Build Luau (via `mlua`) for `wasm32-wasip1` using
  the **official wasi-sdk** (which ships exception-capable libc++/libc++abi, unlike the distro
  package), then provide the small set of WASI imports Luau actually touches (clock, random, fd for
  `print`) from JS. The Luau VM becomes a wasm module the Rust core (also wasm) links or calls.
- **(B) Run the scripting VM in a separate wasm instance / worker**, driven by the same message
  boundary as the renderer. Decouples the C++/exception toolchain from the core wasm.

Either way the **engine core stays pure Rust/wasm**; Luau is a bounded, replaceable "script VM"
component — same adapter philosophy as the renderer (§2a).

### Open risk (be explicit)

The exception-enabled WASI libc++ toolchain is the crux. If official wasi-sdk 25 does not link a
Luau that uses `throw`, the fallback is **(C) a Luau build with exceptions disabled**: Luau's
parser `throw`s can be replaced by abort/error-return in a vendored patch (Roblox itself ships
Luau without C++ exceptions in several targets). This is a known, bounded patch, not a rewrite.

**Status:** host Luau proven; wasm build in progress (official wasi-sdk). The product decision
(Luau) does not change; only the wasm packaging is being pinned down.

## 11. Luau vs Lua 5.4 on wasm — measured results (both paths built)

We took the "Luau + official wasi-sdk" path you chose and pushed it to a conclusion, and in parallel
verified the pure-C alternative. Facts, not guesses:

### Setup (in the kvmfs-16g dev pod)
- Rust 1.100.1, `wasm32-wasip1` target.
- **official wasi-sdk 25** at `/opt/wasi-sdk-25.0-x86_64-linux` (downloaded via the mihomo proxy at
  ~6 MB/s — direct GitHub was ~54 KB/s, 100× slower).
- mlua 0.12 (`vendored`), so Luau / Lua C++/C sources compile with cc-rs.

### Luau (C++): blocked by the WASI no-exceptions runtime
- Host (native) Luau: ✅ works (`sum(1..10)=55`).
- `wasm32-unknown-unknown`: ❌ (no libc).
- `wasm32-wasip1`: **all of Luau's C++ compiles**, but linking fails on the C++ **exception
  runtime** (`__cxa_throw`, `__cxa_begin_catch`, `_Unwind_CallPersonality`, `__gxx_personality_wasm0`).
- Root cause: **official wasi-sdk's libc++abi is built WITHOUT exceptions**
  (`cxa_noexception.cpp.o`, no `cxa_exception.cpp.o`), and WASI has no unwinder. wasi-sdk documents
  that C++ exceptions are unsupported.
- Therefore Luau-on-wasm needs **one** of:
  (a) a **vendored Luau with exceptions disabled** — the parser has exactly **4** sites
      (`Parser.cpp` lines 138, 234, 257, 5601: 2× `throw ParseError`, 2× `try/catch`), replaced with
      the setjmp/longjmp error path Roblox itself uses on exception-less targets. This is a
      **maintained fork** of the Luau source (fragile across upgrades);
  (b) a **custom wasi-sdk built with exceptions** (build libc++abi/libunwind with EH for wasm) —
      heavy, non-standard toolchain.

### Lua 5.4 (pure C): works today, zero patching
- Same crate, `features=["lua54","vendored"]`, compiled with **system clang 21** + **wasi-sdk's
  sysroot** (clang21 accepts mlua's `-wasm-use-legacy-eh` flag; wasi-sdk's clang19 rejects it).
- **Built and ran in wasm**: `node --experimental-wasi-unstable-preview1` → `lua54 sum=55`.
- Size: **560 KB wasm / 193 KB gzip** (release). Pure C, no exception runtime needed.

### Recommendation
- If you want **Luau specifically**, accept a **vendored Luau fork with exceptions off** (4 parser
  sites; setjmp/longjmp). Bounded but maintained.
- If you want **fastest path to a working script layer**, **Lua 5.4** works today with zero code
  changes and a smaller/cleaner toolchain. It lacks Luau's optional types and Roblox niceties, but
  for gameplay scripting inside this engine it is fully sufficient.

Both keep the architecture identical: a Lua VM linked into (or beside) the Rust core, driven over a
narrow boundary — the same adapter philosophy as the renderer (§2a).

## 12. Scene DSL + component model (decided: declarative-Lua data)

### 12.1 One language, not two
We define **one** authoring language for structure — a **declarative scene DSL written as Lua
data** (parsed by the already-present mILua). Models/textures are **not** a new language: they are
**assets** (glTF `.glb` / sprite atlas, §3b) that the DSL *references* by path. Behaviour is Lua
(§10). So: **scene DSL (data) + Lua (behaviour)**, not "two new languages".

**Principle: text is the source of truth, the GUI is a view.** The DSL is authoritative (diffable,
agent/LLM-editable, editable from a phone by changing a few lines); the visual editor is a
projection/editor over this text. This is what makes web/phone editing cheap — a phone doesn't need
3D drag, it edits text.

### 12.2 Component model (not inheritance)
- **Entity** = a `u32` id (generational later).
- **Component** = *pure data*, sparse-stored: `Transform`, `Sprite`, `Animation`, `Collider`,
  `Script`, …
- **System** = behaviour in Rust, fixed evaluaton order, deterministic:
  `input → script on_update (Lua) → physics → animation → render-prep`.
- Built-in components run in Rust systems; a **`Script` component runs Lua**.
This is Unity-flavoured (components, designers attach scripts) while keeping a deterministic tick
(`engine-core`'s `World` grows into this). Full Bevy-style "systems in Rust" is too heavy for a
script-first engine; components are friendlier to "attach a script to an object".

### 12.3 DSL surface (declarative Lua data)
The DSL is Lua that only constructs data (no side effects). A `.scene` file is Lua returning tables;
loading **sandboxes** it (no `io`/`os`/`print` side effects) and **schema-checks** every component
and field (unknown component/field = load error with line info).

```lua
prefab "Coin" {
  Transform {},
  Sprite { texture = "assets/coin.png" },
  Script { source = "scripts/spin.lua" },
}

scene "level1" {
  entity "player" {
    Transform { x = 100, y = 200 },
    Sprite { texture = "assets/hero.png", pivot = "center" },
    Script { source = "scripts/player.lua", on_update = "update", on_collision = "hit" },
  },
  entity "coin3" from "Coin" { Transform { x = 320, y = 120 } },  -- prefab + field override
}
```

**Script attach = a `Script` component.** An entity may hold several `Script` components, executed
in declaration order (deterministic). `prefab` (template) + `entity ... from "prefab"` (with field
overrides) is the reuse mechanism; without it scenes don't scale.

### 12.4 Load pipeline
`scene text → (Lua sandbox) table → spawn IR {entities, components, prefab expansions} →
engine-core World`. The spawn IR is the stable seam: the DSL parser's only job is to produce it,
so a future independent-syntax DSL (option B) would be a mechanical swap.

### 12.5 Status
Design settled (option A). Implementing the minimum closed loop: parse a `.scene` →
`engine-core` ECS (entities + components) → `Script` component drives Lua `update` → render via
PixiJS, verified in a real browser.

## 13. Assets + collaborative document model (implemented)

### 13.1 Asset pipeline (real sprite atlas)
Art is a real PNG atlas, not runtime color. A zero-dependency generator (`gen-atlas.cjs`, Node
`zlib`) writes `assets/atlas.png` (a packed sheet with distinct shapes) + `assets/atlas.json`
(`frames: name -> {x,y,w,h}`). The scene DSL references textures **by name**
(`Sprite { texture = "gem" }`); the renderer resolves the name to a sub-rect of the atlas
(`PIXI.Texture` with a frame). Unknown names fall back to a tinted rect, so a scene never breaks on
a typo. This is the seam for a real DCC pipeline later: swap the generator for an exporter, keep the
`atlas.json` contract.

Wasm exposes the entity's texture name to JS via `body_tex(i)` (writes the name into a shared
buffer, returns length) + `tex_ptr()` — a narrow, allocation-free handoff.

### 13.2 Collaborative document model (server-side, SSE)
The scene document lives on a small HTTP server (`doc-server.cjs`) — the "server-side document
model" from §4:
- `GET /doc` → `{version, text}` (authoritative scene).
- `POST /doc {text}` → save; bumps `version`; broadcasts.
- `GET /events` (SSE) → push `{version}` to all clients on change.

The editor (web **and phone**) is a thin client: it pulls the doc on load, `POST`s on save, and on an
SSE bump from *another* client it re-pulls and reloads the world. The phone is not a port — it is the
same textarea+Reload UI over the same contract. **Last-write-wins per document** for now (a version
counter lets a client ignore its own echo); swapping in a CRDT later keeps this HTTP/SSE contract.

### 13.3 Verified (real headless Chrome, two sessions)
- Asset pipeline: initial scene (6 entities) renders **real atlas sprites** (hero/coin/gem/crate/
  slime), not color blocks.
- Collaboration: session A edits to a 7-entity scene and saves; **session B receives it over SSE**
  and reloads to 7 entities; a fresh session pulls `{version:2, 7 entities}` from the server. HUD
  shows `entities=7 doc=v2`, status "loaded 7 entities (remote)".

### 13.4 Deployment
- Static editor on `:8080` (Service `pixi-2d`), doc server on `:8090` (Service `easy-doc`), both
  exposed via the infra caddy (`<port>--<svc>.sandbox.<node-ip>.nip.io`). Pod stays as-is.

## 14. Playable components, real CRDT, and the release pipeline

### 14.1 Gameplay components (playable)
`engine-core` gained `Input`, `Body` (circle collider + tag + dynamic/solid) and `Contact`, with two
systems in `step()`: **input → player velocity** (the `controlled` entity) and **circle collision
resolution** (dynamic vs solid, pushes out, records contacts). DSL components:
`Body { radius, tag, dynamic, solid }` and `PlayerController {}`; host fns `set_input(l,r,u,d,a)`,
`touching(e, tag)`, `set_scale(e, s)`. So a scene is now **playable**: WASD moves the player, and a
coin's `Script` hides itself when `touching(e,"player")`. Verified: pressing Right moved the player
x 100→214 in a real browser; a native desktop run moved it 100→240 in 1 s.

### 14.2 Real CRDT (Yjs) — replacing last-write-wins
The doc is now a **Yjs `Y.Text`**; a minimal WebSocket relay (`yjs-server.cjs`) applies and fans out
Yjs updates. The textarea binds with a **minimal-diff** sync (common prefix/suffix) so two editors
typing at once **merge** instead of clobbering. Verified: A appends `--edit-from-A`, B appends
`--edit-from-B` concurrently → both peers converge with **both** lines (not one). This is genuine
CRDT convergence; the prior whole-doc POST was last-write-wins.

### 14.3 Release pipeline (three targets, one core)
`scripts/release.sh` builds all three from the same `engine-core`:
- **Web**: `integrated.wasm` (wasm32-wasip1) + atlas + editor → serve statically (primary target).
- **Desktop**: the same core compiled **natively**; `examples/desktop-smoke` runs it headless and
  asserts the sim (tick=60, player.x=240). A windowed desktop host (winit+wgpu) is the phase-2 shell.
- **Android**: `engine-core` builds for `aarch64-linux-android` (verified rlib). A runnable APK adds
  an NDK-linked NativeActivity+wgpu host; the *core* — the deterministic sim — is what this proves
  ships unchanged.

All three building from one core is the §5 claim, now mechanical (`./scripts/release.sh`).

### 14.4 Status
Playable scene, concurrent editing, and a three-target release script — the phase-1 loop is closed
end to end. Remaining product work: real despawn (vs set_scale), animation frames, a windowed
desktop/Android host, and a CRDT-aware scene diff (currently the whole text re-parses on change).

## 15. Editor interaction: inspect components + create objects

Everything stays **text-is-truth**: the ECS is derived from the `.scene`, so inspect/create act on
that pipeline rather than a parallel state.

### 15.1 Inspect (click an object → see its ECS components)
- `engine-core` gained `Name` storage (`set_name`/`name_of`); the DSL entity name is captured on load.
- wasm export `entity_json(i)` serialises entity `i`'s components to JSON in the shared buffer
  (Transform/Sprite/Body/Script/PlayerController), read by JS via `tex_ptr()`.
- The canvas is clickable: a hit-test maps the click to an entity by its world AABB, then the right
  panel renders the component list (name, each component with its fields). Verified: clicking the
  player shows `Transform x=100 y=240 …`, `Sprite texture="hero" …`, `Body radius=20 tag="player" …`,
  `PlayerController`.

### 15.2 Create (new objects)
- Toolbar buttons `+ Player / + Coin / + Crate` append an `entity(...)` line to the scene **text**
  (inserted before the closing `end)`), through the Yjs `Y.Text`. The text change re-parses and the
  new entity appears — and it **collaboratively syncs** to other clients for free (CRDT).
- Verified: `+Coin` raised the entity count 6→7.

### 15.3 Why this shape
- No separate "editor scene state": the `.scene` is the single source; inspection reads the compiled
  ECS, creation edits the text. That keeps the web/phone/desktop views consistent and makes create
  a collaborative operation with no extra code.
- Natural next step: field-level **editing** in the inspector = small targeted text diffs on the
  matched `entity(...)` block (same CRDT path).

## 16. Refactor: JSON scene + external scripts + structured editing (no collaboration)

Per the decision to drop multi-client collaboration, the scene is now **structured JSON** (not Lua
data) and each user keeps a local copy. This fixes the fragile "regex-edit the text" problem and
makes field edits operate on an object tree.

### 16.1 Format
One JSON package → wasm `load_scene_json(ptr,len)`:
```json
{ "scripts": { "coin": "<lua source>" },
  "scene": {
    "prefabs": { "Coin": { "Sprite": {...}, "Body": {...}, "Script": { "source": "coin" } } },
    "entities": [
      { "name": "player", "components": { "Transform": {...}, "Sprite": {...}, "Body": {...}, "PlayerController": {} } },
      { "name": "coin1", "from": "Coin", "components": { "Transform": { "x": 320, "y": 200 } } }
    ] } }
```
- **Scripts are separate files** referenced by name (`Script { source = "coin" }`), so data and code
  are separated; a script file is plain Lua defining `update(e, dt)`.
- **Prefabs** via `from`: components merge with the entity's own (own wins per component).
- Parsing uses `serde_json` (in the wasm build); no bespoke parser.

### 16.2 Structured editing
- The editor holds the scene as a JS object. Clicking an object reads the compiled ECS via
  `entity_json(i)` and shows **editable inputs**; changing a field mutates the object
  (`ent.components[comp][field] = v`) then reloads the wasm world — no text diffing.
- `+Player/+Coin/+Crate` push a structured entity object. `Apply JSON` parses the whole textarea
  package. Default `Body.solid` is now `false` (static doesn't block unless `solid: true`).

### 16.3 Removed
Yjs, the WebSocket relay (`yjs-server.cjs`), the doc server (`doc-server.cjs`), the `easy-yjs` and
`easy-doc` Services, and the CRDT text-binding. No multi-client sync; each user's copy is local.

### 16.4 Verified (real headless Chrome)
- `level1.scene.json` loads 6 entities (prefab expansion: coin1/coin2 inherit Coin).
- Click the player → inspector shows editable Transform/Sprite/Body/PlayerController.
- Set Transform.x = 233 → scene doc x=233 **and** world x 100→233 after reload.

## 17. Editor: script editing, component add/remove, and tests

### 17.1 Edit scripts in the editor
A `Script` component's inspector card shows an inline **Lua editor** bound to `scripts[source]`.
Typing updates the script map; on change it reloads the wasm world (the script is recompiled by
name). Data stays external: the scene references the script by `source`, the body is edited here.

### 17.2 Component add / remove
- Each component card has a **✕** to remove it; the entity title has a **🗑** to delete the entity.
- A bottom **"add:"** row offers buttons for every built-in component not currently present
  (`+Transform/+Sprite/+Body/+Script/+PlayerController`), inserted with sensible defaults.
- Removal of an *inherited* (prefab) component writes `"Comp": null` into the entity's own components;
  the JSON loader treats a `null` component as "absent" (overrides the prefab). `PlayerController`
  is null-safe (only set when the value is non-null). All edits are **structured** (mutate the scene
  object, then reload) — no text diffing.

### 17.3 Tests
- `engine-core`: 7 unit tests (determinism, input→movement, collision push-out+contact, name
  get/set, far-apart no-contact, contact tag recording, multiple script hooks in order).
- `examples/integrated` (`cargo test --lib`, native): 4 tests for the JSON loader — prefab
  expansion + field override, `null` component removes inherited, script binds by source name,
  bad JSON returns -1. A test lock serialises them (the loader uses single-threaded statics).

### 17.4 Verified (real headless Chrome)
- Click player → inspector with editable fields, per-component ✕, entity 🗑, and "add: +Script".
- Add `Script` to the player → present; edit its Lua body → applies; remove `Script` → gone.
- Delete entity (select coin1 → 🗑) → 6→5 entities.

## 18. Playable game, web publishing, and editor undo/redo

### 18.1 Gameplay primitives (engine-core)
Added first-class pieces a real game needs:
- `World::despawn(e)` — real entity removal; `World::alive(e)`; ids never reused (safe for scripts).
- `World::state` (`BTreeMap<String,i64>`) with `state_get/state_add/state_set` — score, lives, flags.
- `World::count_tag(tag)` — e.g. coins remaining.
- `World::bounds: Option<(w,h)>` — clamps every entity inside the world by its sprite/body half-size.
Host exposes these to Lua: `despawn`, `alive`, `state_get/set/add`, `count_tag`, `entity_name`; and to
JS: `state_i64(key)`, `count_tag(tag)`, `entity_alive(i)`.

### 18.2 A real, winnable game
`level1.scene.json` = a player (WASD), two solid crates (obstacles), four coins, a gem, a slime, and
`bounds: [640,480]`. `coin.lua` collects: `state_add("score",1)` + `despawn(e)`. The standalone player
shows a HUD (Score / Coins left) and, when coins reach 0, a **"You win!"** banner with *Play again*.

### 18.3 Web publishing (`scripts/publish.sh`)
Builds the wasm, atlas and vendor, then assembles a self-contained **`dist/`**:
`index.html` (player), `player.mjs`, `wasi-mini.mjs`, `integrated.wasm`, `assets/`, `vendor/pixi.js`,
and `game.json`. `dist/` is the published web game — serve it statically.

**One-click export → publish:** the editor's **Export game** button downloads `game.json` (a
`{scripts, scene}` package). If `export/game.json` (or `$EXPORT`) exists, `publish.sh` uses that exact
package; otherwise it builds from `level1.scene.json` + `*.lua`. So the loop is: edit in the browser →
Export → `EXPORT=export/game.json ./scripts/publish.sh` → ship `dist/`.

### 18.4 Editor undo / redo
Snapshot-based history (deep copy of `{scene, scripts}` pushed before every mutation: field edit,
component add/remove, entity delete, create, apply-JSON). **Undo/Redo** buttons + Ctrl/Cmd+Z /
Ctrl/Cmd+Shift+Z. Verified: add coin 9→10, undo→9, redo→10.

### 18.5 Verified (real headless Chrome + Node)
- engine-core: **10** unit tests; integrated loader: **4** unit tests (native `cargo test --lib`).
- Published player (`dist/`): loads, renders atlas sprites; playing moved Score 0→2, Coins 4→2;
  win banner verified (Score 1, Coins 0, `won=true`, banner visible).
- Editor: click→inspect editable components; add/remove component; delete entity (6→5); **Export**
  yields a valid `{scripts,scene}` package; **+Coin** 9→10; **undo/redo** 9→10→9→10.
- `publish.sh` with `export/game.json` (2 coins) → `dist` has 2 coins (export path proven).

### 18.6 Remaining (future, not blocking "complete 2D engine + web publish")
Parent-child transforms, tilemaps, audio, spritesheet animation playback, and a desktop/Android host
(all out of the web-publish scope). The web loop — author → export → publish → play (win/lose) — is
closed and verified.

## 19. Transform hierarchy (parent / child)

The core of a real object system: entities can be parented, and a child's Transform is stored
**local** to its parent. World positions compose up the chain.

### Engine (engine-core)
- `World::set_parent(child, parent)` — rejects self and cycles (walks the ancestor chain).
  `clear_parent`, `parent_of`, `children_of`.
- `World::world_pos(e)` — local pos + all ancestors' local pos (bounded loop, cycle-safe).
- `despawn(e)` also clears any parent links (children become roots).
- Collisions compare **world** positions; bounds-clamp applies to **roots only** (children follow).
- +3 tests (compose, reject cycles, despawn clears links) → **13 engine-core tests**.

### Scene format / host
- Entity may carry `"parent": "<name>"`. The loader is two-pass: spawn all, then resolve parent
  links by name (so declaration order doesn't matter).
- wasm: Lua `set_parent(c,p)`, `world_x(e)`, `world_y(e)`; `body_x/body_y` now return **world**
  positions so the renderer places children correctly.
- +1 loader test (parenting by name → world pos) → **5 integrated tests**.

### Editor
- Selecting an entity shows a **parent** dropdown (all other entities + "(none)"); changing it writes
  `ent.parent` structurally and reloads. Verified in-browser.

### Verified (Node on published dist + real headless Chrome)
- Static: flag parented to wall1 at local (0,-60) → world (320,100) = wall1 (320,160)+offset. PASS.
- Moving parent: parent 100→130 over 30 ticks; child stays at parent+10 = 140 (tracks). PASS.
- Browser: the child gem renders above the crate at (320,100). Editor dropdown: player→parent wall1
  recorded in the scene. engine-core 13 tests, integrated 5 tests.

## 20. Nested prefabs + deep-merge overrides

Prefabs can now be built from other prefabs (`"from"` inside a prefab), and component overrides are
**deep-merged** field-by-field instead of replacing the whole component.

### Loader (integrated/src/lib.rs)
- `resolve_prefab(prefabs, name)` walks the `"from"` chain (root → leaf), merging each level; cycle-safe
  (bounded, stops on repeat). Unknown prefab ⇒ empty base.
- `merge_components` deep-merges: if base and override are both objects, their fields merge (so an
  override of `Transform.x` keeps `y`, and overriding `Sprite.w` keeps `texture`); a `null` value
  still removes the component.
- +2 tests (nested chain + deep override; prefab cycle is safe) → **7 integrated tests**.

### Verified (published dist)
`ShinyGem` = `from GemNode` (GemNode: Sprite texture=gem w=24, Body radius=12) with `Sprite{w:28}`.
Entity `deco1 from ShinyGem` resolves to: `Sprite{texture:gem, w:28}` (texture from base, w from
override), `Body{radius:12}` (inherited), `Transform{x:120,y:80}` — printed from `entity_json` on the
published `game.json` + wasm. engine-core 13 tests, integrated 7 tests.

## 21. Sprite animation + camera

### Sprite animation (engine-core)
`Sprite` gained `frames` (animation length), `fps`, and an internal `frame_time`. `step()` advances
`frame` deterministically: while `frame_time >= 1/fps`, advance and wrap modulo `frames`. `frames<=1`
or `fps<=0` ⇒ static. wasm exports `body_frame(i)`; the renderer picks `frames[name + "_" + frame]`
from the atlas when the texture has a multi-frame strip.

### Camera (engine-core)
`World::camera: Vec2` (scene `"camera": {x,y}`) — the renderer subtracts it from world positions, so
a level can scroll. wasm exports `camera_x()`/`camera_y()`.

### Atlas
`gen-atlas.cjs` grew to 3 rows and emits a 4-frame `sparkle_0..3` strip (+ a `sparkle` alias with
`strip:4`). The renderer maps `sparkle` + current frame to the right sub-rect.

### Tests
- engine-core: +2 (animation advances & wraps; static stays put) → **15 tests**.
- Scene `level1.scene.json` includes an animated `sparkle1` (frames:4, fps:8).

### Verified
Node on published dist: `sparkle1` frame over time = `0,1,2,3,0,0,1,2,3,0,0,1` (advances, wraps).
Browser: the animated gold sparkle and the parented gem render in the published game.

## 22. Box (AABB) colliders

`Body` gained `hw`/`hh` half-extents: if both > 0 the collider is an **axis-aligned box**, else a
circle of `radius`. A single `resolve_push(a, pa, b, pb)` dispatcher handles all shape pairs and
returns the minimal separating normal + depth:

- **circle–circle**: existing radius-sum push.
- **circle–box**: clamp the circle centre to the box, push along the closest-point normal; if the
  centre is *inside* the box, push out the nearest face.
- **box–box**: AABB overlap on each axis, resolve on the smaller axis.

`level1.scene.json`'s two crates are now box colliders (`Body{hw:32,hh:32,...}`). The loader reads
`hw`/`hh`; wasm exports `body_hw/body_hh` for debug drawing.

### Tests
- engine-core: +2 (circle pushed out of a box; box vs box separates on the smallest axis) →
  **17 tests**.

### Verified (published dist)
Player (circle r20) driven right into a box wall (hw32 at x=200, left face 168) stops at **x=148**
(= 168 − radius), i.e. blocked, not passed through. Scene crates collide as boxes.

## 23. Draw order (z)

`Sprite.z: i32` — higher draws on top. Loader reads `z`; `entity_json` exposes it; wasm exports
`body_z(i)`. The PixiJS stage sets `sortableChildren = true` and each sprite `zIndex = body_z(i)`,
so overlap order is data-driven (e.g. the animated sparkle draws above coins). Scene entities carry
`z` (sparkle 10, coins 5).

## 24. Camera follow

`World` gains `camera_target: Option<Entity>` and `view: (w,h)`. In `step()`, if a target is set the
camera is centered on the target's **world** position and **clamped** to `bounds - view` (never shows
past the world edge). Scene: `"camera": { "target": "player", "view": [640,480] }`.

Wide level: `level1.scene.json` bounds widened to 1400×480 with the player as camera target, so the
web build scrolls.

### Tests
- engine-core: +1 (`camera_follows_and_clamps`: near-left clamps to 0, mid centers at target−320,
  near-right clamps to bounds−view) → **18 tests**.
- integrated: +1 loader test (`loader_camera_follows_target`) → **8 tests**.

### Verified (published dist, Node + browser)
Node on a 1600-wide map: player 102→452→802→1152, camera 0→132→482→832 (follows, clamps at edges).
Browser: walking right scrolled the camera to x=130 for player x=450 (screenshot shows the scrolled
wide level).

## 25. Audio (sound events)

SFX as an **event queue** (wasm can't do audio): Lua `play_sound(name)` pushes a one-shot event;
the host drains the queue each frame and plays it. This keeps the engine deterministic and audio-free.

- wasm: `sound_count()`, `sound_name(i)` (into the shared buffer), `clear_sounds()`.
- player.mjs: a tiny **WebAudio** synth (no assets needed — real builds map names → wav/ogg) drains the
  queue after each tick and plays; audio context resumes on the first key (browser gesture rule).
- `coin.lua` plays `"coin"` on collect (also +1 score, despawn).

### Verified (published dist, Node)
Placing the player on a coin and ticking queues exactly one `"coin"` sound event
(`sound_count=1`, `sound_name="coin"`). Browser loads with the audio path wired (no JS errors).

## 26. Viewport scaling

The player (and the published game) now scales the fixed 640×480 stage to fill the browser while
preserving aspect ratio (`transform: scale(min(innerW/640, innerH/480))`, recomputed on resize).
Previously the canvas sat small in the center; now it letterboxes cleanly to any window/phone size.

## 27. Asset system (stable IDs + manifest + validation)

Textures are no longer referenced by raw frame names scattered in scenes — there is now an **asset
manifest** with stable IDs, and scenes reference **asset IDs**.

### Manifest (`assets/manifest.json`)
```json
{ "version": 1, "atlas": "atlas.png",
  "assets": {
    "a_hero":  { "type": "sprite", "frame": "hero",  "name": "Hero" },
    "a_coin":  { "type": "sprite", "frame": "coin",  "name": "Coin" },
    "a_sparkle": { "type": "sprite", "frame": "sparkle", "frames": 4, "fps": 8 }
  } }
```
- Stable **IDs** (`a_*`) decouple scene data from atlas frame names/layout.
- An asset may carry `frames`/`fps` so an animated sprite is declared once.

### Loader (integrated/src/lib.rs)
- The package is `{ scripts, scene, assets }`. The loader builds `id → frame` (+ `frames`/`fps`) from
  `assets`.
- `Sprite.texture` is resolved: if it's a known asset ID → use its `frame` and inherit `frames`/`fps`
  (scene values still override); otherwise it's treated as a raw frame name; a non-empty id that's
  neither a known asset nor a real frame is recorded as a **missing-asset error**.
- Exports `asset_errors()` / `asset_error_name(i)` so the host/editor can surface broken references.
- +2 tests (`asset_id_resolves_to_frame`, `missing_asset_is_reported`) → **10 integrated tests**.

### Editor
- Loads `assets/manifest.json`; the Sprite **texture field is an asset picker** (dropdown of IDs, with
  the current value preserved if it's not in the manifest). Changing it writes `Sprite.texture`
  structurally and reloads. Verified: dropdown lists `a_hero,a_coin,…,a_sparkle`, current `a_hero`,
  selecting `a_gem` updates the scene.

### Publish
`publish.sh` now emits `{ scripts, scene, assets }` so the shipped game resolves IDs. Scene uses IDs
(`a_hero`, `a_coin`, …).

### Verified (published dist + browser)
Node: `asset_errors=0`; player `a_hero → hero`, coins `a_coin → coin` after load. Browser: the
editor asset picker works and the published game renders correctly.

## 28. Per-component property drawers

The inspector is no longer a flat generic field list for every component — components can supply a
custom UI. The **Body** component has a dedicated drawer:

- a **shape** selector (circle vs box);
- circle → a single `radius` field; box → `hw`/`hh` fields;
- plus `tag`, `dynamic`, `solid` as proper controls (booleans are dropdowns).

Switching shape rewrites `Body` structurally (`{radius}` ⇄ `{hw,hh}`) and reloads; every change goes
through the same undo-aware structured edit path.

### Verified (real headless Chrome)
Select `wall1` (box body): `shape=box`, fields `hw,hh,tag`; switch to circle → fields `radius,tag`,
scene `Body` becomes `{"radius":16,...,"tag":"wall"}` (hw/hh removed). Other components keep the
generic editor; the Sprite drawer already uses the asset picker (§27).

## 29. Tilemaps

A grid-level component for real 2D levels.

### Engine (engine-core)
`Tilemap { cols, rows, tile, origin, data (row-major tile ids), solid (blocking tile ids) }` with
`tile_at`/`is_solid`. `World.tilemaps`. In `step()`, each dynamic body checks the solid tiles its
AABB overlaps and is pushed out by reusing `resolve_push` against each tile cell (circle or box).

- +1 test (`blocked_by_solid_tiles`: a falling circle is stopped by a solid tile row) →
  **19 engine-core tests**.

### Scene / host / renderer
- Scene: `"tilemaps": [{ cols, rows, tile, origin, data:[...], solid:[...], tileset:{id->asset/frame}, z }]`.
- Loader parses tilemaps (world is reset before parsing so they persist). wasm exports
  `tilemap_count/cols/rows/tile/origin_x/origin_y/at(i,cx,cy)`.
- player.mjs builds one PixiJS `Container` per tilemap: each non-empty tile is a sprite from its
  `tileset` frame (or a fallback rect), drawn behind entities (`z=-100`), and moved with the camera.

### Verified (published dist + browser)
Node: `tilemap_count=1, 20x8, tile=32`; floor tile `(0,5)=1`, empty `(0,0)=0`; a player dropped onto
the floor stops at y≈108 (bottom on the floor at y=160), i.e. blocked. Browser screenshot shows the
tile floor + blocks and the player standing on the tiles.

## 30. Text labels + pointer input (card-game foundation)

Two primitives a Hearthstone-style frontend needs, both added to the ECS and the renderer.

### Text component (engine-core)
`Text { content, size, color, anchor_x, anchor_y, z }` + `World.texts`, `attach_text/text/text_mut`.
`hit_test(x,y)` returns the topmost entity whose sprite AABB (or text box) contains the point.
`despawn` clears text. +2 tests (attach/hit-test/edit; despawn clears) → **21 engine-core tests**.

### Pointer input (engine-core)
`Pointer { x, y, down, up, pressed, hit, over }` — a full pointer channel replacing the old
`action`-only tap. wasm `set_pointer(x,y,down,up,pressed)` computes `hit`/`over` via `hit_test`.
Lua: `pointer_x/pointer_y/pointer_down/pointer_hit/pointer_over`, `set_text(e, s)`.

### Renderer / loader
- Loader parses `Text` from the scene; exports `text_of/text_size/text_color/text_anchor_x/y/text_z`,
  `has_text`, `has_sprite` (skip the default-size rect for text-only/HUD entities).
- player.mjs renders a `PIXI.Text` per entity that has text (font "DejaVu Sans, sans-serif"), and
  maps canvas `pointerdown` → world coords (camera-aware) → `set_pointer` for hit-testing.
- A card demo (`cards.scene.json` + `card.lua` + `hud.lua`): three card entities with name/cost labels,
  a title, and a HUD that updates `clicks: N`; clicking a card runs its Script and increments the count.

### Verified (real headless Chrome)
The card demo renders the title, three cards with **Fireball 4 / Shield 2 / Heal 3**, and HUD
`clicks: 21` (pointer clicks reached the scripts). engine-core 21 tests, integrated 10 tests.

### Notes for a real card game
Still needed on the frontend: structured state (hand/board lists, not just i64), tween/sequence
animation (draw/flip/damage popups), and a network client (WebSocket to the server). Text + pointer
are the enabling primitives; this section establishes them.

## 31. Engine-driven card game (wasm owns the state, PixiJS only renders)

Proves the engine can host a card-game frontend, not just a platformer.

### What "engine-driven" means here
The whole card-battle **model and layout live in Lua running inside the wasm engine**. A single
`director` entity's `update(e,dt)` owns hand/board/hp/mana/turn and, every tick, materialises it into
engine entities (one Sprite plate + Text labels per card / minion / hero), repositioning them. The JS
renderer (`player.mjs`) only reads `body_x/body_y/body_tex/body_tint/text_of/text_size/...` and draws
them with PixiJS — exactly the same path as the platformer. So this is the engine actually driving
the card game, unlike `examples/cardgame/` which skipped wasm.

### Engine primitives added for dynamic UI (Lua-exposed)
- `spawn()` — create an entity at runtime (card game spawns dozens per frame into a reused pool).
- `set_pos(e,x,y)` — set/move an entity (attaches a Transform if missing).
- `set_sprite(e,tex,w,h)`, `set_tint(e,color)`, `set_z(e,z)` — author a sprite box at runtime.
- `text_show(e,str,size,color,z,ax,ay)` — attach-or-mutate a Text (no duplicates on reused slots).
- `ent_hide(e)` — hide a pooled slot (sprite w/h=0, text cleared).
- `entity_at(x,y)` — topmost entity under a point (hit-test for clicks).
- Pointer `down`/`up` are now **consumed after scripts run each tick**, so `pointer_down()` is a true
  one-tick edge event (otherwise every tick would re-fire a click).

### Renderer fix
`player.mjs` previously iterated `0..count` with `count` fixed at load time. It now re-reads
`body_count()` each frame and skips dead entities, so **dynamically spawned** cards render. (Platformer
unaffected: ids are contiguous there.)

### Card scene
`cards_engine.scene.json` = one `director` entity with `Script.source = cards_engine`.
`cards_engine.lua` = the whole game: deck/shuffle/draw, mana growth, minion/attack/spell, enemy AI,
turn flow, win/lose, click routing (`on_click` via `pointer_down`+`pointer_x/y`), and per-frame
layout. Laid out for the player's fixed 640×480 viewport.

### Verified
- Node (headless wasm): after 1 tick the engine spawns 28 entities (27 sprites + 21 texts); labels are
  the real hand/heroes/mana (Wolf 2/2 cost1, Golem 5/6 cost4, Heal 4, Bolt DMG2, both heroes 30).
- Node: clicking a hand card at its world position plays a minion onto the board (Wolf appears,
  mana 1→0) — all handled inside wasm/Lua.
- Real headless Chrome (`dist/index.html?game=cards_engine.game.json`): the board renders — enemy
  hero top, you + mana bottom-left, a 4-card hand with names/stats/cost, End Turn; clicking Wolf puts
  a 2/2 Wolf on the board and drops mana to 0.

### Known polish gaps (honest)
Card plates are tinted `crate` textures with separate text labels layered on top, so the art is
placeholder and some label/plate overlap reads roughly. Next: draw proper card frames (a rounded
rect graphic, not a tinted crate), tighten label anchoring, and add tweened movement (draw/flip/attack)
— the remaining animation primitive.

## 32. TypeScript engine (engine-ts) — language decision & card game port

### Why TypeScript over Lua/GDScript
The Lua-in-wasm path (§30–31) worked but was the wrong tool for UI-heavy games:
- **GDScript** is Godot-only; no standalone browser/wasm runtime — using it means adopting all of
  Godot (~30MB wasm + its renderer), abandoning the PixiJS + light-frontend architecture.
- **Lua** costs a third language (Rust + Lua + JS), weak tooling (no static types for our use), and a
  JSON↔Lua marshal layer every frame — for zero benefit on a card game whose rules live server-side.
- **TypeScript** runs in the *same* runtime as the renderer (PixiJS), so game state and display share
  objects: **no marshal**, strong types, editor tooling, hot reload. Since the project is
  browser-native, TS is the native choice.

Measured: pure card logic in TS is ~20–24% longer than Lua, but the layout/render code is shorter
(no per-frame API marshaling) and the third language disappears — net simpler.

We also considered a custom "Python/Lua-like" language compiling to TS to reuse tsc's checker.
Rejected: to make tsc's types meaningful the language must itself carry type annotations (else it
generates implicit `any`), which defeats the "terse, untyped" appeal; and the real cost is tooling
(LSP, two-level sourcemaps), not the compiler. TS already gives terse + typed + tooled.

### engine-ts/ (new, ~450 lines)
A small, typed, PixiJS-backed 2D engine:
- `types.ts` — Vec2/Rect, clamp/lerp/dist, Ease.
- `ecs.ts` — `World` + `Entity` (transform/sprite/text/tags/data); `spawn/despawn/iterate/byTag/worldPos`.
- `tween.ts` — `to/prop/delay` tweens with easing.
- `input.ts` — `Pointer` (down/up/pressed/dragging/start), keyboard, world-space hit-test.
- `ui.ts` — `layoutRow/columns/anchored/inset` responsive layout.
- `render.ts` — the only Pixi-touching module: one display per entity, rounded-rect/circle shapes,
  sprites, text, rotation, alpha, z-sort.
- `game.ts` — `Game` lifecycle: fixed-step update, tween tick, renderer sync, `hitTestPoint`.
- `cardbattle.ts` — a full Hearthstone-style duel on top: deck/draw, mana, minions, attack, spells,
  enemy AI, turns, win/lose, **drag-to-play with a dashed targeting arrow**, **drag-to-attack**,
  tween pop-in + floating damage.

### Rendering note
`Rust/wasm engine-core` remains for deterministic simulation (platformer physics, replay). It is now
**optional**: UI-heavy games use `engine-ts`. Two render paths, one PixiJS.

### Verified (real headless Chrome, examples/ts-cardgame/)
Board renders (circular heroes with HP+Mana, rounded cards + cost gems, unaffordable dimmed, End
Turn clear of the hand). Drag a minion to the table → played (board 0→1, mana 3→2); drag a ready
minion onto the enemy hero → 2 damage (30→28); dashed arrow blue for spells, red over a valid enemy
target. `tsc --noEmit` clean.

## 33. engine-ts maturity: tests, UI kit, editor, player

The TypeScript engine (`engine-ts/`) is now the primary path for UI-heavy games and is production-shaped:

### Testing
`engine-ts/test/*.test.mjs` — **40 node:test cases** over the pure modules:
- types (clamp/lerp/dist/point-in/ease endpoints)
- ecs (spawn/despawn/iterate/byTag/worldPos/parent-chain/clear, component helpers)
- scene (serialize excludeTag, round-trip transform/sprite/text/tags/data, parent-by-index, keepTag)
- tween (animate/delay/onDone/prop/cancel)
- ui layout (layoutRow fit+shrink, columns, anchored, inset)
- **cardrules** (opening draw, deck/uids, play gating, spell damage + death removal, heal cap, attack
  hero/trade/exhausted, enemy turn, win/lose, hand removal, draw cap)
CI (`build.yml`) gains a `typescript` job: `npm install` → `tsc --noEmit` → `tsc` → `node --test`.

### Pure rules extracted
Card-battle rules live in `cardrules.ts` (plain data, optional `Events` hooks), so they are testable
and could be mirrored server-side. `cardbattle.ts` imports the shared `LIB`/`freshDeck`/types — the
tested code is the shipped code.

### UI kit
`ui-kit.ts` immediate-mode widgets: button, panel, bar/hpBar, **slider, checkbox, dropdown, textInput
(DOM overlay for IME/CJK)**, toast, modal. Monotonic draw order (later widgets on top). A showcase
page (`ui-demo.html`) exercises all of them.

### Editor + player (authoring → runtime loop)
- `editor.ts`: palette place, select/drag, inspector (x/y/w/h/radius/z/alpha/**texture**/colour/text),
  **editable name**, undo/redo, **import/export scene JSON**; loads the atlas for sprite frames.
- `player.ts`: loads a scene JSON (`?scene=`) and runs it — drag to move, click to select. The editor's
  export plays back in the player.

### Robustness
`Game.tick` wraps update/render in try/catch (+errorCount): one bad frame can't kill the rAF loop and
freeze rendering (this bug was found and fixed while building the UI demo).

### Build
`engine-ts/build-demos.sh` — one command: typecheck, build, run 40 tests, assemble the shared runtime
(compiled js + vendored pixi + atlas + scene.json) and publish all four demos + a landing page.

### End-to-end test (CI proves the demos actually run)
`engine-ts/e2e/smoke.mjs` (Playwright + a tiny static server) loads each demo in headless Chromium and
asserts zero console/page errors, expected entity counts, and a real interaction:
- ts-cardgame: drag a hand card onto the table → board 0→1, mana spent.
- ts-editor: select + drag an entity → its position changes.
- ts-player: loads the exported scene (6 entities) → drag moves the hero.
- ts-uikit: drag the slider → value rises.
The CI `typescript` job now runs: install → tsc --noEmit → tsc → node --test →
`playwright install --with-deps chromium` → `./build-demos.sh` → `node e2e/smoke.mjs`. This is what
caught a real bug (editor/player fetched `./atlas.json` that the TS CI job didn't ship → 404 console
error); fixed by committing a canonical `engine-ts/assets/atlas.*` that build-demos always copies.
`package.json` exposes `npm run e2e` and `npm run ci:full`.

### Audio coverage
`Sfx` (audio.ts) is now injectable: `new Sfx(mockAudioContextCtor)` so it is unit-testable without a
DOM. `test/audio.test.mjs` has 9 cases — unlock idempotent (one master gain), lazy context creation on
play, per-recipe oscillator counts (click=1, hit=2, win=3), muted no-op, missing-AudioContext no-op,
volume clamping, all recipe names safe. Total unit tests: 40 → 49. The e2e also asserts, after the
card drag-play, that the gesture created an AudioContext (`sfx.unlocked === true`) and a card play
synthesised an oscillator (`lastOscillators >= 1`).

### Production bundle size (tree-shaking)
The bundle previously aliased the prebuilt `pixi.js/dist/pixi.mjs` (a monolithic IIFE-style min) so
nothing could be tree-shaken (~867KB). Aliasing the pixi **ESM source** (`pixi.js/lib/index.mjs`) and
switching the engine to named imports lets esbuild tree-shake: prod bundle drops to **~642KB (−26%)**
for the card game (~630–647KB across demos), verified to still boot + render + run with 0 console
errors, and the minified card-game bundle screenshots a correct board (not blank). `bundle.sh` uses the
ESM alias.

### e2e: prod bundles are functionally verified, not just smoke-checked
The dev cardgame/player interaction checks are factored into shared `driveCardgame`/`drivePlayer`
helpers and run against **both** the unbundled dev page and the minified/tree-shaken `ts-cardgame-prod`
/ `ts-player-prod` bundles: drag-play (board 0->1, mana spent), audio (unlocked + oscillator), scene
load (7 entities), hero drag, and sprite-animation frame advance — so the production bundles are proven
functionally equivalent to the dev pages. editor-prod/uikit-prod still get boot+canvas+zero-error
checks. Now the editor and UI kit are driven on their prod bundles too — place an entity + drag it
(ts-editor-prod), drag the slider + toggle the checkbox (ts-uikit-prod), and a full export->player
round-trip across the minified bundles (ts-editor-prod -> ts-player-prod). All four prod bundles are
therefore functionally verified, not just smoke-checked. Bundle output also carries external source maps
(`--sourcemap=external`, rewritten to app.js.map with a sourceMappingURL comment) so the minified
builds are debuggable. 42 e2e assertions total, all green in CI.

### Source-map validity (not just served)
`engine-ts/e2e/validate-maps.mjs` parses each shipped `examples/ts-*-prod/app.js.map` and asserts it is a
real, resolvable map: `version === 3`, `file === 'app.js'`, non-empty `sources` (465) and `mappings`
(~700K chars), that it references the engine's own `src/*.ts`, and that `app.js` ends with
`//# sourceMappingURL=app.js.map`. 28 checks over the four bundles; wired into CI before the e2e step.

### Platform scope: engine-ts is web-native (explicit descope)
The repo's "web + native desktop + Android from one project" vision is the **Rust `engine-core`** path
(`scripts/release.sh` builds the deterministic sim for wasm32, native desktop, and aarch64-linux-android;
hosts supply the platform shell). `engine-ts` is deliberately **browser-native** — it renders through
PixiJS (WebGL/WebGPU), which needs a DOM/WebGL host, so it targets the **web plus any WebView** (Electron/
Tauri/Android WebView/Capacitor) rather than a from-scratch native or NDK host. This is an intentional
architecture boundary, not an unmet claim: for a deterministic, headless, or pure-native target use
`engine-core`; for UI-heavy 2D with HTML/CSS/PixiJS, use `engine-ts` in a WebView. Packing engine-ts into
a desktop/Android WebView shell (Tauri/Capacitor) is straightforward and can be added if a deliverable
needs a signed binary, but it is out of scope for the engine itself.

### Testability refactor + dead-code cleanup
Pure frame-loop logic was extracted from `game.ts`/`render.ts` into `engine-ts/src/logic.ts` so it is
unit-tested directly (not only via e2e): `accumulatorSteps` (fixed-step accumulator with dt clamp and
carry-over), `advanceFrame` (fps/frameTime -> frame with wrap), and `runStepLoop` (fixed-step loop with
**error isolation** — a throwing step/after is counted and does not abort the loop, runaway steps are
capped). +15 node:test cases (engine-ts total 49 -> 64). `game.ts`/`render.ts` now call these pure
functions, so the tested code is the shipped code.

Dead card experiments were removed: `examples/integrated/{card.lua,hud.lua,cards*.json,cards_engine.*}`
and the old pure-JS `examples/cardgame/` prototype — all superseded by `engine-ts`'s `ts-cardgame`. The
live platformer (`coin.lua`, `game.json`, `level1.scene.json`) and the Rust core PoCs (lua-script /
pixi-2d / min-web, documented history) are retained. Rust tests still green (23 + 10).

### Primary path + robustness (stability contract)
The repository's primary shipped engine is **engine-ts** (browser-native TS + PixiJS). The Rust
`engine-core` is a **supported second target** for deterministic/headless simulation (used by the
platformer + desktop-smoke); the wasm/native/android vision belongs to that crate, not engine-ts. The root
README was reconciled to state this, and `engine-ts/README.md` documents its public modules + build/test
commands as the stability surface (semver-style: `src/logic.ts`, `ecs`, `scene`, `ui-kit`, `game` are the
stable API; game demos are examples).

Robustness tests added (`test/robustness.test.mjs`, +7 -> 71 total): `fitScale` viewport math
(aspect-preserving, letterbox, zero-dim guard); 5000-entity spawn+iterate perf smoke; 10000 worldPos
lookups O(1); a 1-second dt hitch clamped to ~6 steps instantly; a 10000-frame accumulator stability
check. `Game.fitStage`/`Game.watchResize` were added and all four demos now use them; the e2e resizes the
viewport and asserts the stage rescales (scale(1.5) -> scale(0.75)) with zero errors.

### Persistence (versioned saves) + enforced API surface
- `save.ts`: `SaveManager` (slots over a `StorageLike`; `MemoryStorage` for tests/SSR, `localStorage` in
  the browser) writes a versioned envelope `{v, kind:'easy-engine-save', savedAt, scene, state?}`.
  `load` runs `migrate()` which upgrades legacy v0 saves (`data` -> `scene`) to the current `SAVE_VERSION`,
  **rejects newer/unknown versions** instead of mis-reading, and returns undefined on corrupt JSON.
  `loadInto` rebuilds the world with an optional `keepTag` (e.g. UI) preserved. Covers scene+small state
  persistence beyond raw scene JSON. 11 tests (round-trip, state, slot isolation, excludeTag/keepTag,
  v0->v1 migration, newer-version rejection, junk rejection, corrupt-JSON resilience).
- `test/api-surface.test.mjs` + `test/api-surface.json`: enumerates the exports of `dist/index.js` and
  compares against a checked-in snapshot; adding/removing a public export fails the test (breaking-change
  detection), enforcing the stability contract rather than just documenting it. Regenerate intentionally
  with `node e2e/update-api-surface.mjs`. Verified enforcement: dropping `Game` from the snapshot fails
  the test; restored snapshot passes.
  engine-ts unit tests: 71 -> 83 (all green in CI).

### Legacy archive + remappable input + versioning
- **Legacy (option a)**: the Rust `engine-core` and its wasm/native examples (`integrated`, `lua-script`,
  `pixi-2d`, `min-web`, `desktop-smoke`) are marked archived via `legacy/README.md` + a `LEGACY.md` banner
  in each dir, and the CI job was renamed `core-legacy` (it still builds/tests them so they don't rot).
  The root README points to `legacy/`.
- **Remappable input** (`src/bindings.ts`): `KeyBindings` maps physical keys -> named actions with
  `setKeys`/`addKey`/`removeKey`/`reset` and JSON round-trip; `Input.action(name)` / `Input.rebind()`. The
  hardcoded keymap in Input was replaced, so actions are player-remappable without touching game code.
  8 tests. Public surface grew by `KeyBindings`/`DEFAULT_BINDINGS` (API snapshot regenerated intentionally).
- **Versioning policy**: `engine-ts/CHANGELOG.md` (Keep a Changelog + SemVer) documents the API-change
  rules — the public surface is exactly `index.ts` exports / `test/api-surface.json`, enforced in CI;
  saved-game compatibility is governed by `SAVE_VERSION` + `migrate()`. `package.json` bumped 0.1.0 -> 0.2.0.
  engine-ts unit tests: 83 -> 91 (all green).
The persistence and remap layers are now exercised **through a real demo**, not just in isolation: the
scene player uses `SaveManager` (auto-restore a slot on load) and `Input.rebind` (movement by named
actions). The e2e `[persistence + remap]` block asserts a rebind changes which key drives `right` (and
the old key stops), and that save -> page reload -> the world is restored at the saved coordinates.

### Accessibility + performance budget
- `src/a11y.ts`: WCAG contrast math + touch-target sizing (pure, 10 unit tests incl. theme contrast
  13.71:1). e2e `[accessibility]` asserts the DOM text input is focusable and Tab-reachable, theme
  contrast meets AA, and touch helpers classify 48px ok / 30px too small.
- `e2e/perf-gate.mjs` + checked-in `perf/budget.json`: a real budget gate (not a one-off) — median/p95
  per-step time for 2000 entities x 600 frames vs baseline x 2.5 margin, plus a dt-hitch clamp check.
  Wired into CI before the e2e; verified it fails on a tightened budget and passes when restored.

### Internationalization
- `src/i18n.ts`: `I18n` with base-locale fallback + {placeholder} interpolation + runtime `setLocale` and
  onChange listeners; 11 unit tests. The UI-kit demo has an EN/中文 toggle; e2e `[i18n]` asserts the title
  localizes (UI kit -> 界面套件) and the locale flips en->zh. So localization is exercised end-to-end, not
  just as a pure module.

### Canvas-control accessibility
Canvas-drawn controls are now keyboard-operable and touch-sized, not pointer-only. The card game binds
number keys 1-9 to play the matching hand card, E/Space to end the turn, and Enter/Space to restart; the
End Turn button is 116x44 (>= WCAG 44px). e2e `[canvas a11y]` asserts every hand card and the End Turn
button meet the 44px target at rendered size and that keyboard input drives play + end-turn — so canvas
widgets are verified accessible, closing the gap left when only the DOM text input was checked.

### Rolling performance trend gate
Perf gating is trend-based, not a single frozen number: `e2e/perf-gate.mjs` appends each run to
`perf/history.jsonl` and gates against the **trailing-window median** (last 10 samples) x 2.5, falling
back to `perf/budget.json` when history is empty. `src/trend.ts` (median/trailingWindow/trendBaseline/
withinRegression) is unit-tested (9 cases). Enforcement verified: a too-fast injected baseline makes the
gate fail; restored history passes. **CI persists the history across runs** via `actions/cache`
(restore-keys prefix `perf-history-<branch>-`, saved under a per-run key), so the trailing-window median
reflects genuine recent CI history rather than a frozen seed. The history is **committed to git**
(`engine-ts/perf/history.jsonl`) by a CI commit-back step, not kept in the volatile, branch-scoped
actions cache — so a fresh runner, a PR, or a post-eviction run still starts from genuine committed
history via `checkout`. CI records the committed entry count, runs the gate, and **asserts the count
grew** (`after > before`, `before >= 3`) before committing the new sample back (bot author
`ci@easy-engine.local`, `[skip ci]`, guarded so the bot commit can't re-trigger). This makes the
trailing-window median durable across runs, independent of cache TTL/branch scope.

### Touch-input e2e
All earlier e2e drove input with `page.mouse` (pointerType 'mouse'); the touch path was untested. The
e2e `[touch input]` block now dispatches synthetic `PointerEvent`s with `pointerType: 'touch'`
(pointerdown/move/up) to drive drag-play (hand minion -> board) and drag-attack (minion -> enemy hero),
and asserts the canvas received **only** `pointerType === 'touch'` — so the touch path is exercised, not
a mouse alias. The input layer listens to standard pointer events, so touch is the same code path minus
the mouse-specific assumption.

### Editor keyboard + touch operability
The editor's canvas controls are keyboard- and touch-operable too (previously pointer-only): `p` places
the palette entity, `[`/`]` cycle the palette, `Delete` removes the selection, `Ctrl+Z`/`Ctrl+Y`
undo/redo (undo/redo now capture the live state so redo re-applies an undone place). e2e
`[editor keyboard+touch]` drives real keydowns (place count 2->3, Ctrl+Z 3->2, Ctrl+Y 2->3) and a
`pointerType:'touch'` drag that moves the selected entity, plus Delete. `Input.setPointerCapture` is
guarded so synthetic/expired pointer ids don't throw.

### UI-kit keyboard + touch operability
The canvas-drawn UI-kit widgets are keyboard-operable too (were pointer-only): `Ui` has a focus model
(Tab cycles focus; `focus(id)`/`focusedId`/`focusOrder`), the slider adjusts with Arrow keys (step-aware),
the checkbox toggles with Space/Enter, the dropdown changes with Arrow keys and opens with Enter/Space.
`Input.pressedKeys` is a per-frame edge list for widget navigation. Touch already flows through pointer
events. e2e `[uikit keyboard+touch]` drives real keydowns (slider ArrowRight/Left, checkbox Space,
dropdown ArrowDown) and a `pointerType:'touch'` slider drag (0.60 -> 0.95).

### Editor name input + wider WCAG contrast
The editor's DOM name `<input>` is exercised end-to-end: e2e focuses it, commits a name via a real `input`
event, asserts `selected.name` becomes "Boss", and that it survives export/serialize. Two real fixes came
out of this: the inspector skips world interaction while a DOM input is focused (clicking the name field
no longer deselects the entity), and `Ui.textInput` treats the focused field's value as authoritative.
Contrast coverage widened (a11y tests 10 -> 14): `textDim/panel`, `white/primary` (AA normal),
`white/primaryHi` (AA large), `danger/bg`, `good/bg` all meet their WCAG AA thresholds on the real
DefaultTheme surfaces.

### New interaction paths verified on minified bundles
Functional equivalence of the minified/tree-shaken builds is checked for the newer interaction paths, not
just boot/canvas/errors: e2e runs cardgame-prod touch drag-play (board 0->1), editor-prod keyboard place
('p' 2->3) + Ctrl+Z (3->2), and uikit-prod keyboard slider (0.60->0.65) + i18n toggle (en->zh) against the
`ts-*-prod/app.js` bundles. So touch, keyboard, and i18n are proven equivalent in the shipped minified
artifacts.

### Further prod-bundle functional coverage
Beyond touch/keyboard/i18n, the minified bundles are also checked for: `[player-prod]` sprite-frame
animation (frame advances), `[uikit-prod]` dropdown + checkbox via `pointerType:'touch'` (checkbox toggles,
dropdown selects 'Ultra'), and `[editor-prod]` the full import -> export flow (imports two entities and the
imported entity survives `serialize()`). This closes the thinner prod coverage for animation, canvas-widget
touch, and the editor import/export round-trip.

### Network round-trip + RTL i18n
`net.ts` adds `NetClient`, a server-authoritative WebSocket client (the engine is frontend-only; the
server owns rules): it connects, sends moves, and applies `{type:'state'}` frames into a handler. The e2e
`[network round-trip]` spins up an in-process `ws` authoritative server, loads the `net-demo` page pointed
at it, and asserts the client receives initial state, sends a `play`, and the authoritative update
(score/board) is applied. i18n gained RTL support (`direction`/`isRTL`, configurable rtl locales) and an
Arabic table; unit tests cover Arabic translate/interpolate and rtl/ltr direction.

### RTL rendering + network on minified bundle
`Text.align` (through ecs/render/ui-kit) makes canvas text direction-aware. The UI-kit demo's language
toggle cycles en -> zh -> **ar**, and for RTL locales the title is right-aligned (anchorX 1, align 'right')
at the right edge. e2e asserts the Arabic title renders, `direction==='rtl'`, and it is right-aligned at the
right edge — so RTL is exercised in a real render, not just unit-tested. The network round-trip also runs
against the **minified** `ts-uikit-prod/net-demo` bundle (bundled by bundle.sh): client connects, sends a
move, and applies authoritative state — proving the minified build speaks the same protocol.

### Deeper prod-bundle interaction parity
All four minified prod bundles are now driven across the interaction surface, not just a subset:
`[cardgame-prod]` keyboard card play + audio synthesis; `[uikit-prod]` keyboard slider, i18n toggle,
Arabic RTL right-alignment (anchorX 1 / align 'right' / right-edge x), dropdown+checkbox touch, and
network round-trip; `[editor-prod]` keyboard place/undo + import->export; `[player-prod]` animation +
hero drag. This narrows the dev-vs-prod parity gap so the minified builds are exercised for the same
paths as the dev pages.

### Broader locale coverage (en/zh/ar/ja/de)
The UI-kit demo's language toggle now cycles en -> zh -> ar -> ja -> de with complete tables for Japanese
and German. Unit tests cover ja/de translate+interpolate and that switching ja/ar/de keeps correct RTL
detection. e2e asserts each locale's title renders with the right direction/alignment on BOTH the dev page
and ts-uikit-prod: ar is RTL right-aligned (anchorX 1), ja and de are LTR left-aligned (anchorX 0). So
multi-locale coverage is broader than en/zh and verified in rendered output, not just unit-tested.

### NetClient failure paths + reconnect
Network error/reconnect behaviour is covered, not just the happy path. Unit tests with a mock WS (+8):
`onOpen`/`onClose` flip `open`; `send()` returns false before open and after close; authoritative
`{type:'state'}` is applied while non-state/malformed frames are ignored; a fresh `connect()` reconnects and
re-applies authoritative state; a factory throw calls `onError` and leaves the client closed. The e2e
`[network round-trip]` also drives it against the real `ws` server: the server dropping the socket marks the
client closed and `send()` returns false; reconnect re-establishes (opens 2, closes 1) and re-applies the
server's current state.

### Card-game localization + perf-gate flakiness fix
i18n is wired into the **card game** (previously only the UI kit): End Turn, enemy/you, HP/mana, turn
status and win/lose/restart are localized (en/zh/ar/ja/de; ar RTL), cycled with the `L` key. e2e asserts the
localized End Turn renders in zh (结束回合) and Arabic (إنهاء الدور) on the dev page AND ts-cardgame-prod,
and enemy/you labels localize. Separately, the perf-gate regression factor was raised 2.5x -> 4x: the
trailing-window baseline can dip to a fast historical sample, making 2.5x flake under normal CI/local
machine variance; 4x still catches real regressions.

### Editor + player localization; NetClient validation + backoff
i18n now covers the **editor** (toolbar Select/Place/Undo/Redo/Export/Import/New + Inspector title, `Lang`
button cycling en/zh/ar/ja/de) and the **player** (hint line + DOM Lang button; RTL sets the hint's
`direction`). e2e asserts editor toolbar localizes (zh 选择/导出/属性, ja 選択) and player hint localizes
(zh; Arabic with dir=rtl), on the dev page and `[editor-prod]`. NetClient gains **frame validation**
(`validateState` predicate; non-state/invalid frames rejected via onError and never applied) and
**auto-reconnect with exponential backoff** (`autoReconnect`, injectable scheduler; capped, and `close()`
disables it). +5 unit tests cover validation accept/reject, malformed/non-state reporting, backoff growth and
cap, and close-disables-retry.
Localization is now **complete** for the editor and player, not just their toolbars: the editor's
import/export modal titles + hint, Copy/Close/Load buttons, flash/toast messages (copied / imported N /
new scene / placed X via keyboard), parse-error prefix, and inspector labels are all localized
(en/zh/ar/ja/de); the player's save (`Saved slot "{slot}"`) and rebind (`Rebound {action} to {keys}`)
confirmations are localized with RTL direction. e2e asserts these on the dev pages and the editor's modal
strings on `[editor-prod]`.
The editor inspector's remaining numeric labels (Radius/Alpha/Size/Text Z) are localized too, asserted in zh
on the dev page and `[editor-prod]`. NetClient backoff gains optional **jitter** (`jitter` fraction +
injectable `rng`) to de-synchronise reconnecting clients, with 0 = exact exponential (unchanged); +4 unit
tests cover jitter=0 exactness, the reduction bound, non-negativity/boundedness, and cap compliance.
The last residual hardcoded editor/player strings are now localized: the editor New button, the restored
Lang toolbar button, and the Content-presets label, plus the player Lang button label and the scene-load
failure message (i18n hoisted above the fetch). An audit finds no residual hardcoded English chrome in
editor/player; e2e asserts zh 新建/语言/内容预设 on dev + [editor-prod] and the player Lang button → ja 言語.
The UI-kit demo's remaining hardcoded English is also localized — the live-values panel row labels, the
toast text, the modal title/body + Cancel/OK, the 'Button clicked!' message, and the dropdown option labels
(Low/Medium/High/Ultra); the rendered canvas rows use the localized labels (悬停: 0.60 / 画质: 中). e2e
asserts these in zh on the dev page and ts-uikit-prod, so every shipped demo is now fully localized.
Locales also **persist across reload**: `I18n` accepts a `storageKey` (+ injectable `storage`), restores a
valid persisted locale on construction (else initial/base) and writes it back on `setLocale`. All four demos
use `easy-engine:locale`, so the selected locale (and RTL direction) survives a reload; e2e `[locale
persistence]` sets Arabic, reloads, and asserts locale+rtl survive on the dev page and ts-uikit-prod.
DOM overlays are screen-reader friendly: the UI-kit text input uses `role="textbox"` + a localized
`aria-label` (new `ariaLabel` option), and the player confirmation line is a polite live region
(`role="status"` / `aria-live="polite"` / `aria-atomic`). e2e `[aria overlays]` asserts these attributes and
that the live text updates on save, on the dev pages and the uikit/player minified bundles.
Beyond DOM overlays, canvas-drawn demos expose a **polite aria-live status region** summarising their state:
the card game announces turn/HP/hand/board (`#cardgame-status`) and the editor announces selection + entity
count (`#editor-status`), both localized and updated when state changes. e2e `[aria canvas status]` asserts
the region role/aria-live and that its text updates on a real action (card play, editor select), on the dev
pages and the cardgame/editor minified bundles — giving screen-reader users a text representation of
canvas-only content. The scene player and UI-kit demo get the same treatment: `#player-status` announces
scene-loaded / entity count / selection (updated on select), and `#uidemo-status` announces
slider/checkbox/dropdown values (updated on changes). e2e `[aria status player+uikit]` asserts the region
role/aria-live and that the text updates on a real action, on the dev pages and the player/uikit minified
bundles. All four demos now announce canvas state. UI-kit toasts and modal results are announced too
(transient `statusToast`/`statusModal` overrides on `#uidemo-status`), and the editor's canvas import/export
modals expose dialog semantics via a visually-hidden DOM mirror (`#editor-dialog`: role=dialog,
aria-modal=true, aria-label from the localized title, shown only while open). e2e `[aria toast/modal]`
asserts the toast/modal announcements and the editor dialog attributes on the dev pages and the
uikit/editor minified bundles. The UI-kit canvas modal now also mirrors as a DOM dialog
(`#uidemo-dialog`: role=dialog, aria-modal=true, aria-label from the localized title, shown only while open)
with focus moved into it on open and restored on close. e2e asserts the dialog attributes + focus behaviour
on the dev page and ts-uikit-prod. Both the editor and UI-kit canvas-modal DOM mirrors also implement a
standard dialog keyboard contract: **Escape closes** (restoring focus) and **Tab/Shift+Tab is trapped** within
the dialog's focusable buttons (wrapping) while open; the mirrors expose real focusable buttons (Cancel/OK for
the UI kit, Close for the editor) that mirror the canvas controls. e2e asserts Tab-containment and
Escape-close + hide on the dev pages and the editor/uikit minified bundles. The e2e goes further than
"hidden": it asserts Shift+Tab wraps backward and stays inside, that after Escape the underlying canvas modal
state is genuinely cleared (isModalOpen === false; editor showImport===false && showExport===false), and that
focus is restored outside the dialog — on the dev pages and the editor/uikit minified bundles. The editor
dialog mirror now carries two focusable buttons (Copy/Load + Close) so Tab/Shift+Tab genuinely cycle across
elements (asserted: Copy->Close, wrap to Copy, Shift+Tab back to Close), and focus restore is verified to hit
the exact prior element by identity (a known anchor focused before open), not merely "outside the dialog".
The dialog-mirror buttons are also CLICKED (not just focused) and asserted to drive the real canvas action:
UI-kit OK/Cancel close the modal and record the result (`modalResult`), editor Close clears the modal and
Load actually performs the import (an entity appears). The editor export dialog's mirror **Copy** button is
also clicked: it writes the scene JSON to the clipboard (stubbed `navigator.clipboard.writeText` capture) and
shows the localized "Copied to clipboard" flash, asserted on the dev page and ts-editor-prod. Covered on the
dev pages and the uikit/editor minified bundles.
- 153 unit tests.
- 139 unit tests; perf trend reads committed git history on fresh runners (provenance asserted).

### CI triggers: push AND pull_request (perf-trend independence verified on a PR)
The workflow runs on both `push` (main) and `pull_request` (and `workflow_dispatch`). The full pipeline —
typecheck, 128 unit tests, e2e (net/RTL/touch/keyboard/a11y/editor/import-export), source-map validity, and
the rolling perf gate — runs on a PR too. Crucially the perf gate reads the **committed** `perf/history.jsonl`
via checkout, not any branch cache, so its trailing-window baseline is branch/PR-independent. Verified with
a real PR (run on event `pull_request`, branch `ci/pr-verification`): the perf gate logged
`trend(last 10)` with a baseline from 12 committed entries (grew to 13) — i.e. it accumulated from committed
history on a fresh PR runner — and all net/RTL/touch/keyboard/a11y e2e assertions passed. PR #1 was merged.

### Inspector steppers + win/lose restart coverage
Editor inspector numeric -/+ steppers are pointer-operable in e2e (click + -> X 300->301, - -> back) and
the card-game win->restart path is covered (force over=win, press Enter -> HP 30/30, turn back to player,
aria-live status reflects the new game) — on the dev pages and the editor/cardgame minified bundles. This
round also hardened the CI Playwright step against an upstream apt-mirror flake (packages.microsoft.com
403/unsigned during install --with-deps).

### Keyboard nudge + network mid-move disconnect
- Editor keyboard nudge: Arrow keys move the selected entity 1px (Shift+Arrow = undo step) — the keyboard
equivalent of the X/Y steppers; e2e asserts 300 -> 301 -> 300 without the mouse (dev + editor-prod).
- Network mid-move disconnect: the server drops the socket as soon as the client move arrives (before
  state); client sees onClose, state stays uncorrupted (undefined), send() returns false after — dev +
  minified ts-uikit-prod net-demo.

### Player selection + rebind announced via aria-live
- Player #player-status announces canvas selection ("Selected hero.") and rebind actions as a transient
  message ("Rebound right to l"), localized; e2e asserts both on the dev page and ts-player-prod.
