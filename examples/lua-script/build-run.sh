#!/bin/bash
# Build the Lua-script tier proof for wasm32-wasip1 using the official wasi-sdk 25.
#   - Lua is pure C (mlua lua54 + vendored), so no C++ exception runtime is needed (unlike Luau).
#   - We compile the C with SYSTEM clang 21 (accepts mlua's -wasm-use-legacy-eh flag) and link
#     against wasi-sdk's sysroot (up-to-date wasi-libc + setjmp).
# Then run the JS harness to execute a gameplay script inside the module.
set -euo pipefail
export PATH=/root/.cargo/bin:$PATH

SDK=${WASI_SDK:-/opt/wasi-sdk-25.0-x86_64-linux}
SYSROOT="$SDK/share/wasi-sysroot"
LIB="$SYSROOT/lib/wasm32-wasip1"
DIR="$(cd "$(dirname "$0")" && pwd)"

export CC_wasm32_wasip1="clang --target=wasm32-wasi --sysroot=$SYSROOT"
export AR_wasm32_wasip1=/usr/lib/llvm-21/bin/llvm-ar
export RUSTFLAGS="-L $LIB"

cd "$DIR"
cargo build --target wasm32-wasip1 --release
node --experimental-wasi-unstable-preview1 run.js \
  target/wasm32-wasip1/release/lua_script.wasm "$DIR/game.lua" 150
