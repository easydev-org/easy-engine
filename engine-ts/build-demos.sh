#!/bin/bash
# Build engine-ts and assemble every browser demo into examples/, sharing one compiled runtime +
# vendored PixiJS + atlas. One command reproduces all published demos.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"          # engine-ts/
ROOT="$(cd "$HERE/.." && pwd)"                  # repo root
OUT="$ROOT/examples"

cd "$HERE"
echo "[1/4] typecheck + build"
npx tsc --noEmit
rm -rf dist && npx tsc

echo "[2/4] assemble shared demo runtime"
DEMO="$HERE/demo"
rm -rf "$DEMO" && mkdir -p "$DEMO"
cp -r dist/. "$DEMO"/
rm -f "$DEMO"/*.d.ts
find "$DEMO" -name "*.d.ts" -delete 2>/dev/null || true
cp node_modules/pixi.js/dist/pixi.mjs "$DEMO/pixi.mjs"
cp index.html player.html editor.html ui-demo.html net-demo.html sanguosha.html replay-viewer.html games.html "$DEMO"/
cp sample-replay.json "$DEMO"/ 2>/dev/null || true
mkdir -p "$DEMO"/packs
# ship the assembled playable packs (built by wasm-poc/build.sh) with their meta; fall back to raw *.wasm
if [ -d "$ROOT/wasm-poc/wasm-packs" ]; then cp "$ROOT/wasm-poc/wasm-packs/"* "$DEMO"/packs/ 2>/dev/null || true; fi
cp "$ROOT/wasm-poc/"*.wasm "$DEMO"/packs/ 2>/dev/null || true
cp scene.json "$DEMO"/ 2>/dev/null || true
# atlas: prefer the canonical copy shipped with engine-ts (assets/), else fall back to the Rust dist.
if [ -f "$HERE/assets/atlas.json" ]; then
  cp "$HERE/assets/atlas.json" "$HERE/assets/atlas.png" "$DEMO"/
elif [ -f "$ROOT/dist/assets/atlas.json" ]; then
  cp "$ROOT/dist/assets/atlas.json" "$ROOT/dist/assets/atlas.png" "$DEMO"/
fi

echo "[3/4] run unit tests"
node --test "test/*.test.mjs"

echo "[4/4] publish demos -> examples/"
publish() { # name, keep-files... ; copies demo/* then removes files not needed
  local name="$1"; shift
  local dir="$OUT/$name"
  rm -rf "$dir" && mkdir -p "$dir"
  cp -r "$DEMO"/* "$dir"/
  for f in "$@"; do rm -f "$dir/$f"; done
}
publish ts-cardgame editor.html ui-demo.html player.html player.js scene.json
publish ts-editor    ui-demo.html player.html player.js scene.json
publish ts-uikit     editor.html player.html player.js index.html scene.json
publish ts-player    editor.html ui-demo.html index.html
publish ts-sanguosha  editor.html ui-demo.html index.html player.html player.js scene.json
publish ts-replay     editor.html ui-demo.html index.html player.html player.js scene.json sanguosha.html
publish ts-games      editor.html ui-demo.html index.html player.html player.js scene.json sanguosha.html
cp "$OUT/ts-engine-index.html" "$OUT/ts-engine-index.html" 2>/dev/null || true

echo
echo "done. demos:"
for d in ts-cardgame ts-editor ts-uikit ts-player ts-sanguosha ts-replay ts-games; do echo "  examples/$d"; done
echo "  examples/ts-engine-index.html (landing)"
