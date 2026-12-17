# engine-ts — the card-game engine + server + client

One generic turn-based game engine, 11 games, one authoritative server, one browser client. The shipped game artifact
is a single `.wasm` logic pack per game; the TypeScript game modules are the reference/oracle the packs are
verified against.

## Layout (`src/`)

| Path | Responsibility |
|---|---|
| `cardengine/core.ts` | State/event/effect types, the generic engine primitives. |
| `cardengine/state.ts` | Deterministic PRNG (mulberry32), areas, entities, resources, `resolveTarget`. |
| `cardengine/resolution.ts` | Layered stats (auras), triggers, replacements, death interception, SBA. |
| `cardengine/flow.ts` | Turn/flow primitive + pluggable `canAct`. |
| `cardengine/combat.ts` | Optional combat library (damage/heal/death) built on the primitives. |
| `cardengine/effects.ts` | Behaviour registry + `perform` (capability check → run → resolve). |
| `cardengine/ruleset.ts` | A ready Hearthstone-like ruleset (areas/stats/cards/turns). |
| `cardengine/sanguosha.ts` | The 三国杀 ruleset (distance, response windows, dying rescue, duels). |
| `cardengine/persist.ts` | Snapshot/restore with closure registry + deterministic replay. |
| `cardengine/games/module.ts` | `GameModule` contract (`create`/`view`/`intent`) + registry. |
| `cardengine/games/*.ts` | The 11 games as TS modules (the parity oracle), incl. board game `gomoku.ts`. |
| `cardengine/games/wasm-module.ts` | Wrap a `.wasm` pack as a `GameModule` (fresh instance per match). |
| `cardengine/games/wasm-registry.ts` | Load/register downloadable `.wasm` packs (+ `.meta.json`). |
| `cardengine/games/host.ts` | `EngineHost`: local / remote / `.wasm` authorities behind one interface. |
| `cardengine/games/register-all.ts` | Registers all TS game modules (used by the rule tests only). |
| `net-codec.ts` | The wire codec: `[version][kind][MessagePack]` frames (view/intent/control). |
| `net.ts` | `NetClient` — binary WebSocket client with reconnect/backoff/watchdog. |
| `hardening.ts` | Rate limiter (token bucket), audit log, log digest. |
| `theme.ts` | Theme packs (CSS custom properties as data). |
| `qr.ts` | QR generation via the `qrcode` library (mDNS fallback). |
| `lan-discovery.ts` | Join URLs, QR, manual-IP parsing, LAN address enumeration. |
| `app-shell.ts` | The shell page logic (game picker, host/join, pack loader, themes). |
| `games-ui.ts` | The generic game client (renders any `GameView`). |
| `server/games-server.ts` | Authoritative WebSocket server (binary frames, rate limit, audit). |
| `server/lan-host.ts` | LAN host: games-server + mDNS advertisement. |

## Build / test

```bash
npm install
npm run ci        # tsc --noEmit + tsc + node --test "test/*.test.mjs"
npm run e2e       # headless-Chromium smoke over examples/ts-games
./build-demos.sh  # typecheck + build + bundle entries + publish examples/ts-games
npm run server:games   # authoritative server (hosts wasm-poc/wasm-packs)
npm run server:lan     # LAN host (mDNS)
```

The wire protocol is binary only (`net-codec.ts`, MessagePack values): there is no JSON transport.
