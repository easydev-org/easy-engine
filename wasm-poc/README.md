# wasm-poc — feasibility proof for the "downloadable .wasm logic pack" plan

Decision: **B (AssemblyScript → native wasm), single `.wasm` per game, mDNS**.

This directory proves the two hardest unknowns first, before the multi-week port:

- **W0 (poc.ts)** — the wasm ABI: `alloc(len)`, `create(seed,seats)`, `intent(gameId,seat,msgPtr)`,
  `view(gameId,seat)`, with **JSON-over-linear-memory** (a `[u32 len][utf8]` frame). `poc-host.mjs`
  instantiates it in Node and drives a round. → proves toolchain + boundary protocol.
- **W1 (core-rng.ts)** — the deterministic core subset ported to AssemblyScript: **mulberry32 rng +
  move/addStat + shuffle**, identical constants to `engine-ts/src/cardengine/state.ts`. `core-rng-parity.mjs`
  runs the same seeds through the TS engine and the `.wasm` and asserts **byte-identical** rng state,
  shuffle order, and entity state. → proves the core is portable with zero behavioural drift.

Run: `./build.sh`  (needs `asc`: `cd ../engine-ts && npm i -D assemblyscript`).

Results: W0 PASS, W1 PASS (5/5 seeds). This de-risks the plan; the remaining work is mechanical porting
of the Effect union + `data` bag + closure→registry + a JSON/binary codec, validated per-game by the same
parity harness (target: AS-wasm match == TS match for all 10 games).

Next steps per the agreed plan: W2 (Effect+combat+triggers) → W3 (all 10 games) → W4 (single .wasm
loader) → W5 (mDNS LAN host) → W6 (server收口 + anti-cheat). Binary codec replaces JSON after JSON works.
