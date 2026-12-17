# easy-engine — card games

A browser-native **card-game engine** and 10 playable multiplayer games. One TypeScript rules library
(`cardengine`) drives both the browser and the authoritative server; every game also ships as a single
portable **`.wasm`** logic pack.

- **`engine-ts/`** — the product: the generic turn-based game engine, 11 games (10 card games + 五子棋), the authoritative WebSocket server,
  the generic browser client, the app shell, and the `.wasm` packs.
- **`wasm-poc/`** — the AssemblyScript sources for the 10 `.wasm` game packs + the parity harnesses that
  prove each pack matches the TypeScript rules module.
- **`docs/`** — the card model (`card-model.md`), the per-game faithfulness audit (`games-audit.md`) and
  the architecture (`architecture.md`).

## Play

`examples/ts-games/` is the published build (`build-demos.sh`):

- `shell.html` — the app shell: pick one of the 11 games, play local-first, host on a LAN (with a scannable
  QR / manual-IP fallback), load a dropped `.wasm` pack, and switch theme packs.
- `games.html?game=<id>&room=<id>&server=ws://host:port/` — the generic multiplayer client.
- `games.html?pack=./packs/<id>.wasm&seat=0&seats=N` — run a single `.wasm` pack as the local authority.

## Build, test, run

```bash
cd engine-ts
npm install
npm run ci          # typecheck + build + 241 unit tests
npm run e2e         # headless-Chromium smoke over the app shell, multiplayer server + .wasm packs
npm run server:games  # authoritative WebSocket server (hosts the .wasm packs)
npm run server:lan    # same server + mDNS advertisement for LAN play
./build-demos.sh    # assemble examples/ts-games (bundles the browser entries)
```

The `.wasm` packs and their parity gate live in `wasm-poc/`:

```bash
cd wasm-poc && bash build.sh   # builds every game .wasm + runs parity against the TS modules + packs/
```

## Games

blackjack · uno · gofish · loveletter · doudizhu · holdem · werewolf · autochess · hearthstone · sanguosha

Each is a `GameModule` (`create` / `view` / `intent`) and exists both as a TypeScript reference
(`engine-ts/src/cardengine/games/`) and as a standalone `.wasm` pack (`wasm-poc/*.wasm`). The server hosts
the `.wasm` packs; the TypeScript modules are the parity oracle the packs are verified against.
