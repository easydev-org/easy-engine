# lua-script — phase-1 scripting tier (Lua 5.4, wasm)

Proves the **script tier** works: a **Lua 5.4 VM** is compiled to **wasm32-wasip1** and driven from
JS over a tiny stable ABI. This is the "script VM as a module over a narrow boundary" shape (§10/§11
in `docs/architecture.md`) — the engine core stays Rust; Lua is a bounded, replaceable component,
same as the render adapter.

## Why Lua 5.4, not Luau
Measured (see `docs/architecture.md` §11): Lua is pure C, so it builds to wasm with **no C++
exception runtime and zero source patches**. Luau is C++ and wasi-sdk ships a no-exception
libc++abi, so Luau-on-wasm needs a maintained fork. For gameplay scripting, Lua 5.4 is sufficient.

## ABI (src/lib.rs)
- `run_script(ptr, len) -> i64` — evaluate the chunk, return its integer result (or -999 on error).
- `print` inside the script is captured; read it back via `out_ptr()` / `out_len()`.

## Build & run
```sh
./build-run.sh           # builds wasm with wasi-sdk 25 + system clang21, then runs run.js
```
Expected:
```
Lua printed: "score=150"
Lua returned: 150
PASS: Lua script ran inside a Rust-built wasm module, result = 150
```

## Files
- `src/lib.rs` — the cdylib exposing `run_script` + the captured-print buffer.
- `run.js` — Node WASI harness: instantiates the reactor, feeds the script, reads result/output.
- `game.lua` — example gameplay script (score = 10+20+30+40+50 = 150).
- `build-run.sh` — the exact toolchain invocation (system clang21 C + wasi-sdk sysroot; note why).

## Browser path (next)
wasi-sdk's `wasm32-wasip1` module needs WASI imports. In a browser, provide them with a WASI shim
(e.g. `@bjorn3/browser_wasi_shim`) — the same module, a small JS adapter. Or, later, build Lua for
`wasm32-unknown-unknown` with a minimal libc to co-link with the engine core in one module. Either
keeps the boundary the same.
