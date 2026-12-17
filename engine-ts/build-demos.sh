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
cp index.html player.html editor.html ui-demo.html net-demo.html sanguosha.html replay-viewer.html games.html shell.html "$DEMO"/
cp sample-replay.json "$DEMO"/ 2>/dev/null || true
# game catalogue for the app shell (10 built-in games)
printf '%s' '[{"id":"blackjack","title":"Blackjack","minSeats":1,"maxSeats":4},{"id":"uno","title":"UNO","minSeats":2,"maxSeats":6},{"id":"gofish","title":"Go Fish","minSeats":2,"maxSeats":4},{"id":"loveletter","title":"Love Letter","minSeats":2,"maxSeats":2},{"id":"doudizhu","title":"斗地主","minSeats":3,"maxSeats":3},{"id":"holdem","title":"Texas Hold\u0027em","minSeats":2,"maxSeats":6},{"id":"werewolf","title":"狼人杀","minSeats":6,"maxSeats":6},{"id":"autochess","title":"自走棋","minSeats":2,"maxSeats":4},{"id":"hearthstone","title":"炉石传说","minSeats":2,"maxSeats":2},{"id":"sanguosha","title":"三国杀","minSeats":4,"maxSeats":4}]' > "$DEMO"/games.json
# theme packs (built-in demo themes as downloadable json)
mkdir -p "$DEMO"/themes
printf '%s' '{"id":"light-paper","title":"Light (paper)","vars":{"--bg":"#f6f1e7","--fg":"#2a2622","--muted":"#7a7168","--panel":"#fffaf1","--panel-2":"#efe7d8","--border":"#d8ccb6","--border-2":"#e4d9c6","--accent":"#b5651d","--accent-2":"#8a5a2b","--you":"#2f7d32","--warn":"#c0451c","--card":"#fffdf7","--card-border":"#cbbfa8"}}' > "$DEMO"/themes/light-paper.theme.json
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
