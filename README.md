# easy-engine

A **lightweight game engine** with three defining traits:

1. **Edit in the browser** — the whole editor runs as a web app (wasm).
2. **Remote-edit from a phone** — a phone browser is a first-class editor for the same project.
3. **wasm-native, publish everywhere** — one project ships as a web page, a native desktop
   release, and an Android APK.

See [`docs/architecture.md`](docs/architecture.md) for the design and the language decision.

## Status

Skeleton + toolchain proof-of-concept. The `engine-core` crate is a minimal, deterministic,
`no_std`-friendly game-loop core that compiles for **both** `wasm32-unknown-unknown` and native,
which is the load-bearing assumption of the whole design (the same simulation runs in the web
editor, the desktop build, and the Android build).

## Layout

```
crates/
  engine-core/   # deterministic sim core (no_std, no GPU, no OS) — the shared truth
  engine-web/    # wasm bindings + browser host (editor & game runtime)   [planned]
  engine-native/ # desktop host (winit + wgpu)                            [planned]
  engine-android/# Android host (NativeActivity + wgpu/Vulkan)            [planned]
  editor/        # web editor UI (canvas + scene/asset panels)            [planned]
docs/
  architecture.md
```
