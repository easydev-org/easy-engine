# min-web — path-B proof (Rust core + JS render library)

The engine core is Rust (compiled to wasm); the renderer is a JS library it calls through a thin
wasm-bindgen boundary. This example proves that boundary end to end.

```
cargo build --release --target wasm32-unknown-unknown
wasm-bindgen --target nodejs --out-dir pkg target/wasm32-unknown-unknown/release/min_web.wasm
node run.js        # expect: PASS, 60 render calls, x=60.000
```

The `renderer.js` here is a mock; a real build swaps in PixiJS (2D) or OGL (3D) — the Rust side
does not change, it only calls `drawSprite(x,y,tint)`.
