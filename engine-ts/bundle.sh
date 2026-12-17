#!/bin/bash
# Production bundle: esbuild bundles each browser entry into ONE self-contained minified .js (with an
# external source map) so a page needs no import map and no unbundled node_modules graph.
# Entries: the generic game client (games-ui) and the app shell (app-shell). build-demos.sh uses the same
# approach when publishing examples/ts-games; this script is the standalone bundler.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"
echo "[1/2] build (tsc)"
npx tsc

echo "[2/2] bundle + minify with esbuild (self-contained)"
OUT="$HERE/bundle"
rm -rf "$OUT" && mkdir -p "$OUT"
for e in games-ui app-shell; do
  npx esbuild "dist/$e.js" \
    --bundle --minify --format=esm --target=es2020 \
    --outfile="$OUT/$e.min.js" --sourcemap=external --log-level=warning
  echo "  $e.min.js  $(stat -c%s "$OUT/$e.min.js") bytes"
done
