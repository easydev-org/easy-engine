#!/bin/bash
# Release build for all three targets (§5). Web is the primary; desktop + Android prove the
# "same core, three hosts" claim. Run from repo root or any example dir.
#
#   web      -> examples/integrated/{integrated.wasm, assets, index.html} (already the editor)
#   desktop  -> examples/desktop-smoke/target/release/desktop-smoke (native engine-core)
#   android  -> engine-core rlib for aarch64-linux-android (+ note: an APK needs an NDK-linked host)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.cargo/bin:/root/.cargo/bin:$PATH"
SDK=${WASI_SDK:-/opt/wasi-sdk-25.0-x86_64-linux}
SYSROOT="$SDK/share/wasi-sysroot"

echo "==================== WEB ===================="
cd "$ROOT/examples/integrated"
CC_wasm32_wasip1="clang --target=wasm32-wasi --sysroot=$SYSROOT" \
AR_wasm32_wasip1=/usr/lib/llvm-21/bin/llvm-ar \
RUSTFLAGS="-L $SYSROOT/lib/wasm32-wasip1" \
  cargo build --target wasm32-wasip1 --release
cp target/wasm32-wasip1/release/integrated.wasm .
node gen-atlas.cjs assets >/dev/null
echo "web: integrated.wasm ($(stat -c%s integrated.wasm) bytes), atlas + assets ready; serve this dir"

echo "================== DESKTOP =================="
cd "$ROOT/examples/desktop-smoke"
cargo build --release
./target/release/desktop-smoke

echo "================== ANDROID =================="
cd "$ROOT"
cargo build -p engine-core --release --target aarch64-linux-android
echo "android: engine-core built for aarch64-linux-android (rlib)."
echo "         A runnable APK additionally needs an NDK-linked host crate (NativeActivity + wgpu);"
echo "         the CORE is what this verifies — the same deterministic sim ships on all three."

echo
echo "OK: web + desktop + android all build from the same engine-core."
