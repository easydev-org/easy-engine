#!/bin/bash
# Build engine-ts and publish the game demo into examples/ts-games:
#   - compile TypeScript
#   - bundle the two browser entries (games-ui, app-shell) into self-contained minified files
#   - copy the .wasm packs + catalogue + theme packs
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"          # engine-ts/
ROOT="$(cd "$HERE/.." && pwd)"                  # repo root
OUT="$ROOT/examples"

cd "$HERE"
echo "[1/4] typecheck + build"
npx tsc --noEmit
rm -rf dist && npx tsc

echo "[2/4] assemble demo dir"
DEMO="$HERE/demo"
rm -rf "$DEMO" && mkdir -p "$DEMO"
cp games.html shell.html "$DEMO"/
# card-face / card-back textures (data-driven by the renderer)
mkdir -p "$DEMO"/cards && cp "$HERE"/assets/cards/*.png "$DEMO"/cards/ 2>/dev/null || true
# game catalogue for the app shell (10 built-in games)
printf '%s' '[{"id":"blackjack","title":"Blackjack","minSeats":1,"maxSeats":4},{"id":"uno","title":"UNO","minSeats":2,"maxSeats":6},{"id":"gofish","title":"Go Fish","minSeats":2,"maxSeats":4},{"id":"loveletter","title":"Love Letter","minSeats":2,"maxSeats":2},{"id":"doudizhu","title":"斗地主","minSeats":3,"maxSeats":3},{"id":"holdem","title":"Texas Hold\u0027em","minSeats":2,"maxSeats":6},{"id":"werewolf","title":"狼人杀","minSeats":6,"maxSeats":6},{"id":"autochess","title":"自走棋","minSeats":2,"maxSeats":4},{"id":"hearthstone","title":"炉石传说","minSeats":2,"maxSeats":2},{"id":"sanguosha","title":"三国杀","minSeats":4,"maxSeats":4},{"id":"gomoku","title":"五子棋","minSeats":2,"maxSeats":2},{"id":"reversi","title":"黑白棋","minSeats":2,"maxSeats":2},{"id":"connect4","title":"四子棋","minSeats":2,"maxSeats":2},{"id":"xiangqi","title":"中国象棋","minSeats":2,"maxSeats":2},{"id":"chess","title":"国际象棋","minSeats":2,"maxSeats":2}]' > "$DEMO"/games.json
# theme packs (built-in demo themes as downloadable json)
mkdir -p "$DEMO"/themes
printf '%s' '{"id":"light-paper","title":"Light (paper)","vars":{"--bg":"#f6f1e7","--fg":"#2a2622","--muted":"#7a7168","--panel":"#fffaf1","--panel-2":"#efe7d8","--border":"#d8ccb6","--border-2":"#e4d9c6","--accent":"#b5651d","--accent-2":"#8a5a2b","--you":"#2f7d32","--warn":"#c0451c","--card":"#fffdf7","--card-border":"#cbbfa8"}}' > "$DEMO"/themes/light-paper.theme.json
# ship the assembled playable .wasm packs (built by wasm-poc/build.sh) with their meta
mkdir -p "$DEMO"/packs
if [ -d "$ROOT/wasm-poc/wasm-packs" ]; then cp "$ROOT/wasm-poc/wasm-packs/"* "$DEMO"/packs/ 2>/dev/null || true; fi

echo "[3/4] bundle browser entries (self-contained; msgpack/qrcode are bare modules)"
bundle_entry() { # src-entry, out-name
  npx esbuild "dist/$1.js" --bundle --minify --format=esm --target=es2020 \
    --outfile="$DEMO/$2" --sourcemap=external --log-level=warning
}
bundle_entry games-ui games-ui.js
bundle_entry app-shell app-shell.js
# optional PixiJS rendering backend (loaded on demand with ?renderer=pixi)
bundle_entry renderer-pixi renderer-pixi.js
# theme.js is a plain module with no bare imports — copy it for the inline ?theme= loader in games.html
cp dist/theme.js "$DEMO"/theme.js
cp src/sw.js "$DEMO"/sw.js

echo "[3.5/4] generate content-addressed manifest.json (versions + sha256 per file)"
node scripts/gen-manifest.mjs "$DEMO" "$DEMO/games.json"

echo "[4/4] publish -> examples/ts-games"
rm -rf "$OUT/ts-games" && mkdir -p "$OUT/ts-games"
cp -r "$DEMO"/* "$OUT/ts-games"/
echo
echo "done: examples/ts-games"
