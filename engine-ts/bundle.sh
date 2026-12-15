#!/bin/bash
# Production bundle: produce minified, self-contained demo builds with esbuild. Each entry (cardbattle,
# editor, player, ui-demo) + pixi.js is bundled into ONE minified .js, so a demo needs no import map and
# no unbundled module graph. Output goes to engine-ts/bundle/<name>/ (published as examples/*-prod).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
OUT="$HERE/bundle"
ENTRIES="cardbattle editor player ui-demo"

cd "$HERE"
echo "[1/3] build (tsc)"
npx tsc

echo "[2/3] bundle + minify with esbuild"
rm -rf "$OUT" && mkdir -p "$OUT"
for e in $ENTRIES; do
  npx esbuild "dist/$e.js" \
    --bundle --minify --format=esm --target=es2020 \
    --alias:pixi.js=./node_modules/pixi.js/dist/pixi.mjs \
    --outfile="$OUT/$e.min.js" \
    --log-level=warning
  echo "  $e.min.js  $(stat -c%s "$OUT/$e.min.js") bytes"
done

echo "[3/3] assemble self-contained prod dirs"
mk_prod() { # srcdir-name, entry, html-src
  local name="$1" entry="$2" html="$3"
  local dir="$ROOT/examples/$name"
  rm -rf "$dir" && mkdir -p "$dir"
  # one minified bundle, no import map needed
  cp "$OUT/$entry.min.js" "$dir/app.js"
  # rewrite the html to only load app.js (drop the import map + module src)
  node -e '
    const fs = require("fs");
    let h = fs.readFileSync(process.argv[1], "utf8");
    h = h.replace(/<script type="importmap">[\s\S]*?<\/script>\s*/g, "");
    h = h.replace(/<script type="module" src="[^"]*"><\/script>/g, "<script type=\"module\" src=\"./app.js\"></script>");
    fs.writeFileSync(process.argv[2], h);
  ' "$HERE/$html" "$dir/index.html"
  # atlas (sprites/animations)
  [ -f "$HERE/assets/atlas.json" ] && cp "$HERE/assets/atlas.json" "$HERE/assets/atlas.png" "$dir"/
  # scene for the player
  [ "$entry" = "player" ] && cp "$HERE/scene.json" "$dir"/
  echo "  examples/$name (bundled)"
}
mk_prod ts-cardgame-prod cardbattle index.html
mk_prod ts-editor-prod   editor     editor.html
mk_prod ts-uikit-prod    ui-demo    ui-demo.html
mk_prod ts-player-prod   player     player.html

echo
echo "prod bundles:"
for d in ts-cardgame-prod ts-editor-prod ts-uikit-prod ts-player-prod; do
  echo "  examples/$d/app.js  $(stat -c%s "$ROOT/examples/$d/app.js" 2>/dev/null || echo '?') bytes"
done
