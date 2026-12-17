#!/bin/bash
# Build the wasm-PoC modules (W0 = ABI/protocol, W1 = deterministic core subset) and run parity vs TS.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ASC="$HERE/../engine-ts/node_modules/.bin/asc"
cd "$HERE"
echo "[1/3] W0 ABI PoC"
"$ASC" poc.ts -o poc.wasm --runtime stub --optimize >/dev/null
node poc-host.mjs poc.wasm
echo "[2/3] W1 deterministic core (rng + move/stat + shuffle)"
"$ASC" core-rng.ts -o core-rng.wasm --runtime stub --optimize --initialMemory 4 >/dev/null
echo "[3/3] parity vs TS engine"
node core-rng-parity.mjs core-rng.wasm
