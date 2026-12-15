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
   ├── engine-render   wgpu renderer (shared by desktop+web+android; GPU only)
   ├── engine-assets   asset pipeline (images/audio/atlases), content-addressed
   ├── engine-web      wasm-bindgen host: canvas, input, asset fetch, editor bridge
   ├── engine-native   winit + wgpu desktop host
   ├── engine-android  NativeActivity + wgpu/Vulkan host
   └── editor          the web editor UI (scene tree, inspector, asset panel, preview)
```

Rule: **dependencies point down to `engine-core` only.** Rendering/hosts depend on core; core
depends on nothing. That is what keeps the three release targets honest.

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

## 7. Open decisions to settle before real coding

1. **Scripting language** (Rust-DSL vs Luau) — affects the whole designer-facing surface.
2. **Editor document model** (CRDT framework vs custom op-log) — affects collab + phone editing.
3. **WebGL2 fallback** on/off at launch — affects iOS/old-Android reach.
4. **Android min API / Vulkan-only** — affects device coverage.
