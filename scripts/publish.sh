#!/bin/bash
# Publish the 2D game as a self-contained web release under dist/.
# Produces: dist/index.html (player), player.mjs, wasi-mini.mjs, integrated.wasm,
#           assets/ (atlas), vendor/pixi.js, game.json (the scene+scripts package).
# Serve dist/ with any static server to play; that folder IS the published game.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/examples/integrated"
DIST="$ROOT/dist"
export PATH="$HOME/.cargo/bin:/root/.cargo/bin:$PATH"
SDK=${WASI_SDK:-/opt/wasi-sdk-25.0-x86_64-linux}
SYSROOT="$SDK/share/wasi-sysroot"

echo "[1/4] build wasm"
cd "$SRC"
CC_wasm32_wasip1="clang --target=wasm32-wasi --sysroot=$SYSROOT" \
AR_wasm32_wasip1=/usr/lib/llvm-21/bin/llvm-ar \
RUSTFLAGS="-L $SYSROOT/lib/wasm32-wasip1" \
  cargo build --target wasm32-wasip1 --release
cp target/wasm32-wasip1/release/integrated.wasm ./integrated.wasm

echo "[2/4] ensure atlas"
[ -f assets/atlas.png ] || node gen-atlas.cjs assets >/dev/null

echo "[3/4] ensure pixi vendor"
[ -f vendor/pixi.js ] || { npm install pixi.js@8 --no-audit --no-fund >/dev/null 2>&1; mkdir -p vendor; cp node_modules/pixi.js/dist/pixi.min.mjs vendor/pixi.js; }

echo "[4/4] assemble dist/"
rm -rf "$DIST"
mkdir -p "$DIST/assets" "$DIST/vendor"
cp player.html          "$DIST/index.html"
cp player.mjs           "$DIST/player.mjs"
cp wasi-mini.mjs        "$DIST/wasi-mini.mjs"
cp integrated.wasm      "$DIST/integrated.wasm"
cp assets/atlas.png assets/atlas.json "$DIST/assets/"
cp vendor/pixi.js       "$DIST/vendor/pixi.js"
# game.json = the scene package (scripts + scene), always rebuilt from the source scene + scripts so
# publishing reflects the current level. (An editor "Export" can overwrite game.json before publish.)
node -e '
  const fs=require("fs");
  const scene=JSON.parse(fs.readFileSync("level1.scene.json","utf8"));
  const scripts={}; for (const f of fs.readdirSync(".")) if (f.endsWith(".lua")) scripts[f.replace(/\.lua$/,"")]=fs.readFileSync(f,"utf8");
  fs.writeFileSync("game.json", JSON.stringify({scripts, scene}, null, 2));
'
# If the editor exported a game.json to $EXPORT (or ./export/game.json), publish THAT exact package
# (one-click export -> publish). Otherwise build from the source scene + *.lua files.
EXPORTED="${EXPORT:-$ROOT/export/game.json}"
if [ -f "$EXPORTED" ]; then
  cp "$EXPORTED" "$DIST/game.json"
  echo "  game.json: from export ($EXPORTED)"
else
  node -e '
    const fs=require("fs");
    const scene=JSON.parse(fs.readFileSync("level1.scene.json","utf8"));
    const scripts={}; for (const f of fs.readdirSync(".")) if (f.endsWith(".lua")) scripts[f.replace(/\.lua$/,"")]=fs.readFileSync(f,"utf8");
    fs.writeFileSync("game.json", JSON.stringify({scripts, scene}, null, 2));
  '
  cp game.json "$DIST/game.json"
  echo "  game.json: built from level1.scene.json + *.lua"
fi

echo
echo "published -> $DIST"
echo "  files: $(ls "$DIST" | tr '\n' ' ')"
echo "  wasm:  $(stat -c%s "$DIST/integrated.wasm") bytes"
echo "serve: (cd $DIST && python3 -m http.server 8181)  -> http://localhost:8181/"
