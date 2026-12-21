# Architecture — card games

Product: a browser-native card-game engine + 10 multiplayer demos. There is one shipped stack (TypeScript)
and one game artifact (a single `.wasm` pack per game); the TypeScript game modules are the parity oracle.

## 1. The card engine (`engine-ts/src/cardengine/`)

Generic and game-agnostic — no Hearthstone-specific concepts in the core:

- **Areas** are free-form strings (no hardcoded `onboard`); **capabilities** are predicates over state, not
  stored action lists; **stats** are a pluggable `StatDef` table.
- **Auras** are a pull-based layered fold (layer/order/op: add·set·mul·min·max), deterministic order.
- **Triggers / replacements / SBA / death interception** run through one resolution pipeline.
- **Flow** is a first-class primitive with a pluggable `canAct`; **per-entity resources** (e.g. action
  points) with cost as ruleset policy. Response windows are re-entrant prompts (`promptQueue`).
- **Persistence**: the action log is the source of truth; snapshots are a cache (closure registry +
  `schemaVersion`).

Combat (damage/heal/death) is an optional library (`combat.ts`), not core. `ruleset.ts` is one ruleset
(Hearthstone-like); `sanguosha.ts` is another, proving the engine hosts very different games.

## 2. Games (`cardengine/games/`)

One contract: `GameModule { create, view, intent }`. All 10 games implement it:

blackjack · uno · gofish · loveletter · doudizhu · holdem · werewolf · autochess · hearthstone · sanguosha

The server hosts **`.wasm` packs** (`wasm-module.ts` adapts a `.wasm` to `GameModule`; `wasm-registry.ts`
loads `<id>.wasm` + `<id>.meta.json`). The TS modules (`register-all.ts`) are used by the rule tests as the
parity oracle the `.wasm` packs are verified against.

## 3. Transport (`net-codec.ts`, `net.ts`, `server/games-server.ts`)

Every WebSocket frame is binary: `[u8 version][u8 kind][MessagePack]`. Kinds: view (server→client), intent
(client→server), control (join/joined/error/audit…). MessagePack is a mature standard library
(`@msgpack/msgpack`); the engine does not hand-roll a value codec.

The server is authoritative: it is intent-only, sends per-seat views (hands masked), keeps an audit log,
rate-limits intents (token bucket), and verifies a match by replaying the intent log on a fresh `.wasm`
instance (the `verify` message; same idea as `verifyReplay`).

### Horizontal scaling (P5)

A room's authoritative state is a small **replayable record** `{game, seed, seats, seq, intentLog, tokens,
reserved}` stored in **one SQL DB model** behind the `RoomStore` interface (`room-store.ts`):

The data model is **normalised** — JSON only where it is genuinely free-form (the per-intent payload):

| table | columns | role |
|---|---|---|
| `rooms` | name PK, game, seed, seats, seq, last_active, created_at, state_digest | room metadata / version / TTL |
| `leases` | name PK, node_id, until | ownership + expiry (atomic takeover) |
| `seats` | room_name, seat, token, reserved_until, PK(room_name,seat) | per-seat credentials / reconnect |
| `events` | room_name, ord, seat, msg JSON, PK(room_name,ord) | append-only accepted intents (`msg` is game-defined) |

Both stores are built on **Drizzle ORM** — one shared set of queries (select / insert / upsert / conditional
update) for both dialects; only the column types differ per dialect:

- `SqliteRoomStore` — Node's built-in `node:sqlite` (via `drizzle-orm/sqlite-proxy`): `:memory:` or a file
  path (WAL + busy_timeout).
- `PgRoomStore` — PostgreSQL via `pg` (via `drizzle-orm/pg-proxy`; a cluster shared by all nodes).
- `roomDb('postgres://…')` selects Postgres; anything else is SQLite.

Recovery is the same on either DB: `create(seed, seats)` + replay `events` in `ord` order (the determinism
`verify` proves). Writes are saved BEFORE the new state is broadcast, so a client that saw an update implies
it is already durable. wasm never talks to the DB (the store runs in the Node server).

- **Ownership = a lease** (`nodeId` + ttl). A second node cannot mutate a room another node holds; a dead
  node's lease expires and another node can take the room over (rebuild + continue, tokens intact).
- **TTL reaping**: idle rooms are dropped from memory after `ROOM_TTL_MS`; expired records are deleted from
  the store after `ROOM_EXPIRE_MS` (no unbounded room/memory leak).
- `routeRoom(name, nodes)` is a stateless consistent-hash helper for a gateway to pick a node per room.
- `GET /health` reports `{ok, node, rooms}`.
- Env: `ROOM_DB` (`:memory:` default, a file path, or `postgres://…`), `NODE_ID`, `ROOM_TTL_MS`, `ROOM_EXPIRE_MS`, `LEASE_TTL_MS`.

## 4. Client (`games-ui.ts`, `app-shell.ts`, `theme.ts`, `qr.ts`, `lan-discovery.ts`)

- `games-ui` renders any `GameView`; it runs either against the authoritative server or a local `.wasm`
  pack (`?pack=`).
- `app-shell` is the entry point: pick a game, host on a LAN, join by server URL, drop a `.wasm` pack,
  switch theme packs. `lan-discovery` + `qr` provide the mDNS fallback (scannable QR / manual IP).
- Theme packs are data (CSS custom properties) applied to the generic renderer.

## 5. wasm packs (`wasm-poc/`)

Each game is an AssemblyScript module exporting `create`/`intent`/`gview` (JSON over linear memory). A
shared `build.sh` compiles every game, runs a parity harness against the real TS module (same seed/intents
→ same view; rule-heart fuzz tests for doudizhu `classify` and holdem `evalHand`), and assembles
`wasm-packs/` (10 packs + meta). `build.sh` is the single source of PASS evidence.


## 5.1 Presentation layer (renderer)

Rules (`create/view/intent`) stay separate from how a game is DRAWN. Two tiers share one contract:

- **Layout DSL (`presentation.ts`)** — pure data on the view: seat layout (line/ring/duel/grid), zone layouts
  (fan/row/grid/slot/stack with anchor/orderedBy/faceDown), and structured prompt actions (select cards, pick
  a target, static payload). `GAME_LAYOUTS` holds one per game.
- **Generic renderer (`renderer.ts`)** — draws any GameView from that DSL: cards as faces/backs, zones,
  chips, and a PromptBar that collects card/seat selections and sends the intent. A simple prototype game
  needs only rules + a layout object → a playable table, no frontend code.
- **Custom renderer (tier 2)** — `registerRenderer(gameId, fn)` lets a polished game take over its own
  screen (anything it likes), reading the same GameView + actions and sending the same intents. Games without
  one fall back to the generic renderer; the choice is per game id.

The wasm packs return the viewer's own hand and a structured prompt; the parity-only `x` diagnostic is
stripped before a view is sent to a client.


### Targeting & chained choices (presentation layer)

- **Legal targets are computed by the game's rules** (in its `gview`/`view`), not by a shared framework: the
  action's `target.targets` is the authoritative set of legal ids (seats for `kind:'player'`, card uids
  otherwise). The renderer only highlights/limits to that set; `select.choices` does the same for cards.
- **One target per step.** There is no `min/max` target count. A sequential multi-step choice (e.g. "pick a
  murloc, then a beast, then a dragon") is a state machine in the game: it issues one `prompt` per step with
  `prompt.chain = { step, total }` and the legal targets for that step. The client auto-enters target mode for
  each step, fires the intent for the clicked target, and shows an "撤回上一步" control when `step > 1`
  (sending `{type:'undo'}` so the game re-issues the previous step — nothing is applied until the last step).
- Target-picking UX: legal targets get a dashed highlight; a red dashed arrow follows the pointer from the
  chosen card/tool to the pointer; selecting a target fires the intent (or the next chain step). Actions are
  a floating menu next to the selected card (no permanent bottom bar); plain prompts with only a target action
  auto-enter target mode.


## 5.2 Game library, asset downloads and incremental updates

The home screen (`shell.html` + `app-shell.ts`) lists the open games with **two separate version tracks** per
game: the **logic pack** (`packs/<id>.wasm` + `.meta.json`, the authoritative rules) and the **client art**
(`cards/*.png`, `themes/*.json`, shared by all games). Existing games also have a shared art bundle panel.

- `scripts/gen-manifest.mjs` (run by `build-demos.sh`) writes `manifest.json`: content-addressed versions
  (hash of the bundle) + per-file `{path, sha256, bytes}` for app, art, each game's logic and art.
- `src/assets.ts` + `src/hash.ts`: the client asset manager. Installed versions + file hash index live in
  localStorage (`easy-engine:assets`); binary assets are stored in **Cache Storage** (`easy-engine-assets-v1`).
  `installGame()` / `installArt()` download only files whose hash changed (**incremental update**), verify
  sha256, cache them, and delete files removed in the new version. `statusFor()` reports installed vs latest.
- `sw.js`: Service Worker — shell is network-first with cache fallback; `packs/cards/themes` are cache-first
  from the same asset cache, so an installed game runs **offline**. Registered by the shell and game pages.
- The home screen shows per game: 未安装 / 有更新 / 已就绪, logic `old → new`, art `old → new`, size, download
  progress; buttons install / incremental-update / uninstall / play (play enabled only when installed).

## 6. CI (`.github/workflows/build.yml`)

typecheck → build → unit tests (`test/*.test.mjs`, incl. AI env/self-play + worker RPC) → Playwright e2e (app shell, multiplayer server, `.wasm` packs).

## 7. AI / RL layer (`engine-ts/src/cardengine/ai/`, `tools/train/`)

Every game is abstracted as one generic loop: **masked view → legal candidates → intent → reward**. There
is no per-game AI code; only optional per-game hints.

- `actions.ts` — expands a `GameView.prompt.actions` DSL (select / target / payload) into concrete intents,
  using the **same mapping as the renderer's `fire()`** (select → `uids`/`uid`/`rank`, target → `target`,
  payload merged). DOM-free, so UI and AI share one definition.
- `hints.ts` — optional per-game extras: 斗地主 combinations, 情书 Guard guesses, 炉石 `actor` + attack targets,
  三国杀 `sg:*` card actions, 自走棋 buy, 狼人杀 phase actions, 钓鱼 (rank × target), 五子棋 win/block score.
- `observation.ts` — one fixed-size encoder for all games: `Float32Array(OBS_DIM=8127)`, `OBS_VERSION=5`.
  State block `[0:702]`: bias, turn, seat one-hot, chip hashes + numbers, own-hand rank histogram
  (3..2/小王/大王) + card hashes, table, per-seat status one-hot, prompt summary, and the **history block**
  (last `MAX_HISTORY=8` accepted-action events, `EVENT_FEATS=31` each: seat one-hot, type hash, count/10,
  target/64, slot/225, played-rank histogram, pass flag; plus per-seat cumulative played-rank histograms
  6×20, global played-rank histogram 20, total event count). Events come from `GameEnv.events`, recorded
  generically on every accepted intent (seat, type, selected items looked up in the actor's pre-action
  view, target, board slot) — no per-game code, works for TS modules and `.wasm` packs. For card games
  this is card counting (own hand + played ⇒ unseen); for board games items are empty and the event
  carries the slot, so it degrades to a move history. Candidate block `[702:702+225*12]`: 12 floats per
  candidate (type, pass/end, play-like, card count, target, rank, guess/value, present, max/min rank,
  distinct ranks, board slot). Mask `[..+225]`; `MAX_CAND=225` covers a full 15×15 board.
  `boardObserve(view, cands)` gives 4×15×15 spatial planes (my pieces, opponent pieces, legal candidate
  cells, valid cells) for grid games. Input is `view(g, seat)` → opponent hands masked.
- `env.ts` — `GameEnv { reset/create, actors, view, observe, candidates, step, clone, rewards, done }`
  over any `GameModule` (TS rules or a shipped `.wasm` pack). `actors()` fast path inspects only the turn
  actor's view (and scans other seats only for simultaneous phases like werewolf); views are cached per
  state and invalidated on every accepted intent. `clone()` branches via JSON snapshot for TS modules and
  via replay log for wasm packs. `rewards()` is `+1` winner / `-1` losers / `0` draw.
- `bots.ts` — `random`, `heuristic` (hint priors), `search` (1-ply lookahead). Baselines + play-through tests.
- `arena.ts` — `playEpisode` / `evaluateMatch` (handles multi-actor phases like werewolf, retries rejected
  hint candidates, optional observation recording for RL rollouts).
- `policy.ts` — zero-dependency inference for exported policies (`EEPN` binary: JSON header + float32
  weights). Two modes matching the PyTorch trainer: `mlp` (state trunk + candidate encoder + pointer head)
  and `conv` (3×3 conv trunk over board planes + 1×1 cell head; candidate logits = cell logits at the
  candidates' slots; global-pooled conv features + state trunk for the critic). `PolicyNet`, `PolicyBot`,
  `policyBot`, `pickFromLogits`, `slotsOf` are exported. Verified bit-for-bit against PyTorch.
- `rollout.ts` — **in-Node rollout worker** (JSON-lines RPC): `sync` loads a `.policy`; `rollout` runs a
  batch of complete episodes (self-play or vs built-in bots) in-process with `PolicyNet`, returning samples
  (states, candidate features, variable-K counts, actions, logp, value, return; board planes + slots for
  conv). `eval` runs greedy policy-vs-bot evaluation (per-seat W/D/L). No per-step RPC.
- `worker.ts` — legacy step-level env RPC (`reset`/`step`/`step_bot`/`info`), kept for single-step
  debugging and tests.
- `tools/train/` — Python trainer (PyTorch, device-agnostic `cuda`/`mps`/`cpu`): `rollout.py`
  (`RolloutPool`/`Worker` parallel Node workers), `model.py` (mlp/conv policy), `ppo.py` (masked PPO:
  rollout batch → update → export+sync → eval), `export_policy.py` (`.pt` → `.policy`), `eval_policy.py`,
  `bench_train.py`, `smoke.py` (torch-free). Rules/actions/observations stay in TypeScript; Python only
  learns. Rollouts run on CPU in Node with the same `.wasm` packs; only the PPO update uses the device.
