#!/bin/bash
# Production bundle: produce minified, self-contained demo builds with esbuild. Each entry (cardbattle,
# editor, player, ui-demo) + pixi.js is bundled into ONE minified .js, so a demo needs no import map and
# no unbundled module graph. Output goes to engine-ts/bundle/<name>/ (published as examples/*-prod).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
OUT="$HERE/bundle"
ENTRIES="cardbattle editor player ui-demo net-demo sanguosha-ui replay-viewer games-ui"

# --mode merged (default): self-contained web demos (client only; a local AI game, no backend).
# --mode split:  two deployable artifacts — a client web bundle + a standalone authoritative server.
MODE="merged"
for arg in "$@"; do
  case "$arg" in
    --mode=*) MODE="${arg#--mode=}" ;;
    --mode) shift ;;
    split|merged) MODE="$arg" ;;
  esac
done
if [ "${1:-}" = "split" ] || [ "${1:-}" = "merged" ]; then MODE="$1"; fi

cd "$HERE"
echo "[1/3] build (tsc)"
npx tsc

echo "[2/3] bundle + minify with esbuild"
rm -rf "$OUT" && mkdir -p "$OUT"
for e in $ENTRIES; do
  npx esbuild "dist/$e.js" \
    --bundle --minify --format=esm --target=es2020 \
    --alias:pixi.js=./node_modules/pixi.js/lib/index.mjs \
    --outfile="$OUT/$e.min.js" --sourcemap=external \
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
  # external source map, rewritten so app.js points at app.js.map (debuggable minified builds)
  if [ -f "$OUT/$entry.min.js.map" ]; then
    node -e '
      const fs = require("fs");
      const [src, dst] = [process.argv[1], process.argv[2]];
      const map = JSON.parse(fs.readFileSync(src, "utf8"));
      map.file = "app.js";
      fs.writeFileSync(dst, JSON.stringify(map));
    ' "$OUT/$entry.min.js.map" "$dir/app.js.map"
    # ensure the bundle ends with a sourceMappingURL comment pointing at app.js.map
    node -e '
      const fs = require("fs");
      const f = process.argv[1];
      let js = fs.readFileSync(f, "utf8");
      js = js.replace(/\n?\/\/# sourceMappingURL=.*$/m, "");
      js = js.replace(/\s*$/, "") + "\n//# sourceMappingURL=app.js.map\n";
      fs.writeFileSync(f, js);
    ' "$dir/app.js"
  fi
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
  # sample replay for the viewer
  [ "$entry" = "replay-viewer" ] && cp "$HERE/sample-replay.json" "$dir"/ 2>/dev/null || true
  echo "  examples/$name (bundled)"
}
mk_prod ts-cardgame-prod cardbattle index.html
mk_prod ts-editor-prod   editor     editor.html
mk_prod ts-uikit-prod    ui-demo    ui-demo.html
mk_prod ts-player-prod   player     player.html
mk_prod ts-sanguosha-prod sanguosha-ui sanguosha.html
mk_prod ts-replay-prod replay-viewer replay-viewer.html
mk_prod ts-games-prod games-ui games.html

# extra bundled entry for the network demo inside uikit-prod (page needs its own bundle + html)
mkdir -p "$ROOT/examples/ts-uikit-prod"
cp "$OUT/net-demo.min.js" "$ROOT/examples/ts-uikit-prod/net-demo.js"
node -e '
  const fs = require("fs");
  let h = fs.readFileSync(process.argv[1], "utf8");
  h = h.replace(/<script type="importmap">[\s\S]*?<\/script>\s*/g, "");
  h = h.replace(/<script type="module" src="[^"]*"><\/script>/g, "<script type=\"module\" src=\"./net-demo.js\"></script>");
  fs.writeFileSync(process.argv[2], h);
' "$HERE/net-demo.html" "$ROOT/examples/ts-uikit-prod/net-demo.html"
echo "  examples/ts-uikit-prod (net-demo bundled)" 

echo
if [ "$MODE" = "split" ]; then
  echo "[split] assembling CLIENT + SERVER artifacts"
  SPLIT="$ROOT/examples/split"
  rm -rf "$SPLIT" && mkdir -p "$SPLIT/client" "$SPLIT/server"
  # ---- CLIENT: the card game bundle + a room lobby UI ----
  cp "$OUT/cardbattle.min.js" "$SPLIT/client/app.js"
  [ -f "$OUT/sanguosha.min.js" ] && cp "$OUT/sanguosha.min.js" "$SPLIT/client/sanguosha.js"
  [ -f "$OUT/cardbattle.min.js.map" ] && cp "$OUT/cardbattle.min.js.map" "$SPLIT/client/app.js.map"
  cp "$HERE/assets/atlas.json" "$HERE/assets/atlas.png" "$SPLIT/client"/ 2>/dev/null || true
  # lobby page: join a room, show seat / opponent, leave (loads the same app.js)
  cp "$HERE/split-lobby.html" "$SPLIT/client/index.html"
  # ---- SERVER: the authoritative TS server as a standalone, dependency-free package ----
  # esbuild bundles card-server + cardrules + ws into ONE node file (no node_modules needed to run it).
  npx esbuild "dist/server/card-server.js" \
    --bundle --platform=node --format=cjs --target=node20 \
    --outfile="$SPLIT/server/card-server.cjs" \
    --log-level=warning
  npx esbuild "dist/server/ss-server.js" \
    --bundle --platform=node --format=cjs --target=node20 \
    --outfile="$SPLIT/server/ss-server.cjs" \
    --log-level=warning
  cat > "$SPLIT/server/package.json" <<'PKG'
{
  "name": "easy-engine-card-server",
  "private": true,
  "description": "Authoritative card-battle server (Node + TypeScript, shares cardrules with the client).",
  "scripts": { "start": "node card-server.cjs", "start:sg": "node ss-server.cjs" },
  "dependencies": {}
}
PKG
  cat > "$SPLIT/README.md" <<'RM'
# split deployment (client + independent server)

Two separately deployable artifacts produced by `bundle.sh --mode split`:

- `client/`  — the static web build (card game). Open `index.html?server=ws://<host>:<port>/&room=<id>`.
              It renders only; all rules/state are authoritative on the server.
- `server/`  — the authoritative Node + TypeScript servers (import the same rules modules):
              `npm start` runs the card-battle server (PORT 8093);
              `npm run start:sg` runs the 三国杀 server (PORT 8094).

They share one rules module, so there is no rule drift. This is the "front-end + back-end packaged
separately" mode; the default `--mode merged` builds self-contained client-only demos (local AI).
RM
  echo "  examples/split/client (static web build)"
  echo "  examples/split/server (authoritative TS server)"
fi

echo
echo "prod bundles:"
for d in ts-cardgame-prod ts-editor-prod ts-uikit-prod ts-player-prod ts-sanguosha-prod ts-replay-prod; do
  echo "  examples/$d/app.js  $(stat -c%s "$ROOT/examples/$d/app.js" 2>/dev/null || echo '?') bytes"
done
if [ "$MODE" = "split" ]; then
  echo "split:"
  echo "  examples/split/client/app.js  $(stat -c%s "$ROOT/examples/split/client/app.js" 2>/dev/null || echo '?') bytes"
  echo "  examples/split/server/card-server.cjs  $(stat -c%s "$ROOT/examples/split/server/card-server.cjs" 2>/dev/null || echo '?') bytes"
fi
