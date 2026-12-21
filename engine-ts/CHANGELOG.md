# Changelog

All notable changes to **engine-ts** (the shipped engine) are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/); versioning follows
[Semantic Versioning](https://semver.org/).

## Versioning & API-change policy

`engine-ts` uses SemVer. The **public API** is exactly the set of symbols exported from
`engine-ts/src/index.ts` and recorded in `engine-ts/test/api-surface.json` (enforced by
`test/api-surface.test.mjs` in CI). While `0.x`:

- **MAJOR** (0.x → 0.(x+1)): a removal or incompatible change to a public export.
- **MINOR** (0.x.y → 0.x.(y+1)): a new public export or backward-compatible behavior addition.
- **PATCH**: fixes that keep the surface and behavior compatible.

Rules:

1. Any change to the public surface must update `test/api-surface.json` **intentionally** with
   `node e2e/update-api-surface.mjs`, and the change must be listed here.
2. Demo files (`cardbattle`, `editor`, `player`, `ui-demo`) are examples, not API — they may change freely.
3. Saved-game compatibility: `src/save.ts` envelopes are versioned (`SAVE_VERSION`) and migrated forward
   via `migrate()`; removing/renaming a saved field requires a migration step.

## [Unreleased]

### Changed — lobby: two options (single-player vs AI / multiplayer room); host adds AI seats in the room screen
- LOBBY (`shell.html` + `app-shell.ts`): clicking a game opens a modal with a seat-count selector and
  exactly TWO choices — **单机打 AI** (`room.html?mode=ai`, starts immediately, other seats are heuristic AI)
  and **多人房间** (`room.html?create=1`, enters the room screen). The old matchmaking / local-room /
  spectate / custom room-name controls were removed from the lobby.
- ROOM SCREEN (`room.html` + `room-ui.ts`): shows the seat layout (joined / empty / AI), the room code, and a
  copyable invite link (+QR) for friends. The **host** (first human to join, `host` flag from the server)
  can add an AI to any empty seat (click the seat or “＋ 添加 AI 补位”) or remove an AI seat; other players
  cannot. The game starts only when the table is full (humans + AI); when full, clients auto-enter.
- SERVER (`games-server.ts`): control frames `addBot {bot, seat?}` / `removeBot {seat?}` (host only, only
  before the first intent), `host` seat tracked and persisted (`room-store.ts` `host` / `bots` columns with
  SQLite/PG migrations), `members` carry `bot` + `host`; a generic **bot runner** (`actingSeats` +
  `candidatesForView` + `pickHeuristicAction` + `buildEvent`) plays AI seats automatically through the
  same `intent` path and replay log as humans, and broadcasts after each human move.
- SINGLE-PLAYER (`games.html?ai=1`): local wasm host gains `viewFor(seat)` / `sendAs(seat, msg)` and the
  page runs the same heuristic AI for the other seats in-process (no server needed).
- `ai/events.ts`: shared `buildEvent(view, seat, msg)` used by `GameEnv`, the server bot runner and the
  browser AI seats; `observation.candidatesForView(view, gameId, events)` and `bots.pickHeuristicAction`.
- Tests: `test/ai-room.test.mjs` (4 tests: host adds AI → AI plays; only host may manage AI; remove AI /
  human takes seat / persistence; AI seats skipped for humans); e2e shell/library/room updated for the two
  lobby options + host add-AI + single-player mode. Total 299 unit tests.

### Fixed — all-AI games now always finish (UNO wild colour, werewolf prompts/skips, 三国杀 flow/draw, 象棋 draw, hunter shot)
- **UNO**: `hints.uno.extraActions` adds one candidate per colour for wild/wild4 (the renderer adds `color`;
  the generic expansion had none, so every wild play was rejected and all-AI games never finished).
- **狼人杀** (TS + wasm): `gview` now emits real prompt actions (kill/check/heal/poison/pass/vote/shoot) instead
  of an empty action list; the dead-seat gate no longer blocks the hunter's `shoot`; `advancePhase()` skips
  night phases whose role is dead (witch/seer), so the game can't stall.
- **三国杀** (TS + wasm): `sgBeginTurn` advances `flow.actor` (previously only seat 0 could ever act — the
  old "quirk" made all-AI games spin forever); dead seats are skipped when advancing the turn; when every
  living player's deck is empty the round ends as a draw (no reshuffle in this ruleset).
- **中国象棋** (TS + wasm): 60-move (120-ply) no-capture draw rule (mirrors chess) so endless shuffling ends.
- `test/ai.test.mjs` 23 tests (all-heuristic games finish for every pack); all 20 parity checks PASS, 294 unit
  tests pass; full all-AI completion verified for all 15 games.

### Added — heuristic AI for every game (scoreAction priors in `ai/hints.ts`)
- Every one of the 15 games now has a `scoreAction` prior so the `heuristic` bot is meaningful everywhere
  (previously doudizhu/hearthstone/sanguosha/autochess/werewolf/gofish/gomoku/connect4 only):
  - 情书: card-value + Guard guess preference + target low-hand opponent;
  - 炉石: play cards / attack enemy minions or hero (only ready board units), lethal-aware;
  - 三国杀: response-window aware (`sg:shan`/`sg:tao`/`sg:duelSha`), sha/duel low-hp targets, tao when hurt;
  - 自走棋: buy by stats/cost, refresh only when rich, ready when broke;
  - 狼人杀: role-aware (heal/check/kill/vote/shoot with deterministic target spread);
  - 钓鱼: ask ranks with most copies, book-aware, avoid immediately repeating a failed ask;
  - UNO: dump action/high cards, save wilds, prefer finishing when ≤2 cards;
  - 德州: hole-card strength (pair/suited/high) → fold/call/raise;
  - 21点: stand 17+, hit <12, double 10/11;
  - 五子棋: win/block scoring + centre bias; 四子棋: centre columns + adjacency; 黑白棋: corner/edge;
  - 国际象棋/中国象棋: piece-value capture bonus + centre control;
  - 斗地主: bid by hand, play combos, pass when weak.
- `scoreAction(view, action, events)` now receives the generic event history; `heuristicBot` passes it.
- `test/ai.test.mjs` 22 tests (every game has scoreAction; heuristic > random on gomoku/holdem/autochess);
  total 294 unit tests.

### Added — per-position policies (landlord/farmer networks), multi-position `.policy` export
- `ai/hints.ts`: optional `AiHints.position(view, seat)` (斗地主: landlord=0, farmer=1 from public status);
  `ai/policy.ts` v3 header gains `positions` (+ optional `positionMap`), `PolicyNet` loads one network per
  position and `forward(..., pos)` / `chooseIndex` dispatch by the seat's position; `rollout.ts` records
  `pos` per sample and evaluates per-position (`perPos`); `worker.ts` unchanged.
- `tools/train/model.py`: `MultiPosition` (ModuleList of Policy nets) + `build_multi`; `export_policy.py`
  writes `positions` in the header; `ppo.py`/`dmc.py` gain `--positions N`; `eval_policy.py` prints
  per-position W/D/L.
- Verified PyTorch vs TS `PolicyNet` forward parity for mlp, multi-position and conv modes (max |Δ| = 0).
- 斗地主 experiment with `--positions 2` (DMC+replay, 192×2 MLP): 24 updates → 0.12 vs random / 0.38 vs
  heuristic; 49 updates → 0.08 / 0.20 (best checkpoint saved at 0.25 mean). Still far from DouZero;
  per-position alone does not fix the instability within CPU-scale training.

### Added — DMC trainer with replay buffer + opponent pool
- `tools/train/dmc.py`: replay buffer (default 120k transitions), `--grad-steps` gradient steps per update
  sampled from the buffer, `--opponent-pool`/`--opponent-pool-prob` mixed opponents, `--epsilon` linear
  decay, best-checkpoint saving by eval score (`--eval-every`). Generic (mlp/conv, all games).
- 斗地主 experiments (CPU, 4 workers, 400 updates planned): PPO v6 reached 0.97/0.87 (vs random/heuristic)
  at update 39 then collapsed; DMC+replay reached only 0.12/0.07 by update 79 (loss ~0.8, still
  underfitting). The 斗地主 pipeline is functional end-to-end (full legal moves + card counting + DMC/PPO
  + `.policy` export + eval), but reaching DouZero-level strength needs per-position networks (landlord /
  farmer) and much more compute (DouZero used 4 GPUs for days).

### Added — 斗地主 legal move generator (hints) + DMC trainer + exploration
- `ai/hints.ts` 斗地主 `extraActions` now enumerates the full legal move set from the hand (singles, pairs,
  triples, triple+single/pair, straights, pair straights, airplanes with wings, four+2, bombs, rocket) and
  filters against the last play using the generic event history (`events` is now passed to `extraActions`).
  Bidding phase keeps the prompt's bid actions. Previously only singles/pairs/triples/bombs were offered
  (the wasm prompt only exposes `select` with no combo expansion), which capped 斗地主 AI strength.
- `ai/rollout.ts`: `epsilon` exploration parameter on rollouts (ε-greedy candidate sampling) for DMC.
- `tools/train/dmc.py`: Deep Monte-Carlo self-play trainer (DouZero-style): ε-greedy rollouts → replay of
  `(state, cand, action, return)` → supervised MSE on the chosen candidate's logit (Q(s,a) → seat return) +
  small value head; same network/observation/export as PPO.
- Tests: `test/ai.test.mjs` 20 tests; 斗地主 response candidates verified legal (all accepted by rules).

### Added — observation v5 (candidate rank histogram) + trainer opponent pool / smoke test
- Candidate features now 32 floats (`CAND_FEATS=32`, `OBS_VERSION=5`, `OBS_DIM=8127`): the 12 scalar
  features plus a 20-dim rank histogram of the candidate's selected cards — the generic action encoding
  (DouZero-style) for card games; empty for non-card actions.
- Trainer: `--opponent-pool` now actually mixes per-seat pool bots into rollouts (probability
  `--opponent-pool-prob`), plus `--ent-coef`, `--epochs`, `--minibatch`. Added `smoke_policy.py`
  (torch end-to-end: 1 update → export `.policy` → eval).
- Trained checkpoints (CPU, 4 workers): `gomoku` conv(32,32) 330K params 80 updates → beats random 40/40
  (vs heuristic 0/40, undertrained); `doudizhu` MLP 411K params 120 updates → ≈ random baseline (≈1/3 vs
  all-random) — pipeline works, sample efficiency is the bottleneck.

### Added — generic event history in the observation (observation v4): card counting for every game
- `GameEnv` now records a generic accepted-action **event log** (`events: ActionEvent[]`): seat, intent
  type, the selected items resolved from the actor's pre-action view (name/rank/suit/kind), target and
  board slot. No per-game code — works for TS modules and `.wasm` packs alike; `clone()` copies it.
- Observation **v4** (`OBS_VERSION=4`, `OBS_DIM=3627`, `OBS_BASE_DIM=702`): new history block in the state
  features — last `MAX_HISTORY=8` events (`EVENT_FEATS=31` each: seat one-hot, type hash, count/10,
  target/64, slot/225, played-rank histogram, pass flag) + per-seat cumulative played-rank histograms
  (6×20) + global played-rank histogram (20) + total event count. For card games this is card counting
  (own hand + played cards ⇒ unseen cards); for board games items are empty and events carry the slot, so
  it degrades to a move history.
- `test/ai.test.mjs`: 20 tests (adds event-history + clone/replay coverage); total 292 unit tests.

### Changed — AI observation v3, in-Node parallel rollouts, conv/MLP policy export (`.policy`)
- **Observation v3** (`OBS_VERSION=3`, `OBS_DIM=3238`): state block (313 floats: turn/seat/result, chip
  hashes + parsed numbers, own-hand **rank histogram** 3..2/小王/大王 + card hashes, table, per-seat status
  one-hot, prompt summary) + **12-float candidate features** (type, pass/end, play-like, card count, target,
  rank, guess/value, present, max/min rank, distinct ranks, board slot) + candidate mask. `MAX_CAND=225`
  covers a full 15×15 board. Board games also expose 4×15×15 spatial planes (`boardObserve`: my pieces,
  opponent pieces, legal cells, valid cells).
- **In-Node rollout workers** (`ai/rollout.ts`): run complete self-play / vs-bot episodes in-process with
  the current policy (TS `PolicyNet`), returning one batch of samples per request (states, candidate
  features, variable-K counts, actions, logp, value, return; board planes + candidate slots for conv
  policies). No per-step Python↔Node RPC. `GameEnv.actors()` fast path (only the turn actor's view) +
  per-state view cache make episodes ~2× faster.
- **Policy inference** (`ai/policy.ts`, exported as `PolicyNet`, `PolicyBot`, `policyBot`, `pickFromLogits`,
  `slotsOf`): loads the compact `EEPN` binary from `tools/train/export_policy.py`; two modes mirroring
  `tools/train/model.py` — `mlp` (state trunk + candidate encoder + pointer head) and `conv` (3×3 conv trunk
  + 1×1 cell head, candidate logits = cell logits at candidate slots, pooled conv features for the critic).
  Verified bit-for-bit against PyTorch.
- **Trainer rewrite** (`tools/train/`): `rollout.py` (`RolloutPool`/`Worker` parallel Node workers),
  `model.py` (mlp/conv PyTorch policy), `ppo.py` (masked PPO: rollout batch → update → export+sync →
  greedy eval), `export_policy.py` (`.pt` → `.policy`), `eval_policy.py` (policy vs bots / random baseline
  with per-seat breakdown), `bench_train.py`, `smoke.py` (torch-free). Removed the old per-step RPC
  `env.py` / `export_json.py` / `export_onnx.py`.
- Measured (CPU, 4 workers): 斗地主 16 episodes/update ≈ 1.45s rollout + 0.6s update (11 eps/s); 五子棋 conv
  ≈ 5.9s + 0.8s (2.7 eps/s). Tests: `test/ai.test.mjs` 18 tests (incl. rollout worker + PolicyNet mlp/conv);
  total 290 unit tests.

### Added — generic AI / RL layer (`ai` public export) and Python trainer
- **AI layer** (`src/cardengine/ai/`, exported as `ai` from `src/index.ts`; public API snapshot updated):
  every game is abstracted as one generic "masked view → legal candidates → intent → reward" loop.
  - `actions.ts`: expands the `prompt.actions` DSL (select / target / payload) into concrete intents with
    the same mapping as the renderer's `fire()`; DOM-free.
  - `hints.ts`: optional per-game extras only (斗地主 combos, 情书 Guard guesses, 炉石 `actor`/attack,
    三国杀 `sg:*`, 自走棋 buy, 狼人杀 phases, 钓鱼 rank×target, 五子棋 win/block scoring).
  - `observation.ts`: one fixed-size masked `Float32Array` encoder (see the v3 entry below).
  - `env.ts`: `GameEnv` over any `GameModule` (TS rules or `.wasm` packs) with `actors()`, `candidates()`,
    `observe()`, `step()`, `clone()` (snapshot for TS, replay log for wasm), `rewards()` (+1/-1/0).
  - `bots.ts` (`random`, `heuristic`, `search`), `arena.ts` (`playEpisode`/`evaluateMatch`, multi-actor
    phases, hint-retry fallback, observation recording), `worker.ts` (JSON-lines RPC for external trainers).
  - `GameEnv.actors()`/`candidates()` handle games with implicit turns (三国杀 play phase, 狼人杀 night
    phases); wasm draw sentinels (`-1`/`-2`) map to zero rewards.
- **Python trainer** (`tools/train/`, see the parallel-rollout entry below for the current design).
- **wasm packs**: game packs are now built with AssemblyScript `--runtime incremental` (real GC) so repeated
  `intent`/`gview` calls over long self-play episodes no longer exhaust memory (`inBump` input arena reset at
  the start of every `intent`); parity helper modules stay on `--runtime stub`. All 20 parity checks pass and
  all 15 packs self-play to completion with random/heuristic bots.
- Tests: `test/ai.test.mjs` (observation, expansion, candidates for all 15 games, self-play over all
  wasm packs + TS modules, heuristic win-rate, clone determinism, hint coverage, workers, PolicyNet).

### Added — standalone room screen, full-table rule, matchmaking queue; 斗地主 hand sorting
- 斗地主: hand is now shown sorted from high to low (大王 > 小王 > 2 > A > K … > 3, equal values by uid) in both
  the TS module and doudizhu.wasm (parity 5/5 + 5/5); multi-card play works (select pair/triple/straight →
  出牌). TS cards carry suits (parity unchanged).
- ROOM SCREEN (`room.html` / `room.js`): a separate page for every room — shows game, room code, invite
  link, seat list (joined/empty with online dots) and a start button that is DISABLED until the table is
  full ("必须满人才能进游戏"). Online: joining via the room link creates the room on first join; when the
  last seat fills, all clients auto-enter the game. Local (`mode=local`): game only starts when all seats
  have local player identities (prompt creates a new identity); the joined seats are saved and restored by
  games.html?localroom=1.
- MATCHMAKING QUEUE: shell "快速匹配（满人后自动开局）" → room.html?match=1; server keeps a per-game queue
  (`queue`/`unqueue` control frames), broadcasts waiting/need counts; when enough players request the
  same table size the server creates a `match-xxxx` room, reserves each seat with a token, sends
  `{type:'matched', room, seat, token}`; clients store the token and enter the game directly. `/queues`
  exposes queue sizes.
- Shell lobby: 快速匹配 / 创建·加入房间 / 创建本地房间 / 观战; public room list "加入" goes to the room screen.
- e2e `room.mjs` (room wait→full→game, matchmaking 2 players→one room→seats 0/1, local room full→game) + CI;
  all 12 e2e suites PASS; 272 unit tests.

## [Unreleased]

### Added — game settings menu: reconnect, restart (local), save/open replay, fullscreen, leave
- Gear (⚙) button in the game bar opens a settings modal:
  · online: 重连服务器 (reconnect with seat token, keeps room state), 保存录像 (asks the server for the
    room record: game/seed/seats/names/accepted intents), 打开录像, 全屏（横屏）, 离开房间;
  · local room: 重新开始 (replay empty log), 保存录像 (local wasm host log), 打开录像, 全屏.
- Replay file (`easy-engine-replay` JSON): `{kind, version, game, seed, seats, names, log, savedAt}`;
  download as `easy-engine-replay-<game>-<timestamp>.json`.
- Replay viewer: opens a saved file, rebuilds the game locally with the game's wasm pack (fetch
  `./packs/<game>.wasm`), shows a bottom replay bar: ◀ 上一步 / step counter / 下一步 ▶ / 播放(pause, 800ms) /
  view-seat selector / 退出录像; the board renders the reconstructed state at each step.
- Server: new `replay` control frame returning the replayable record; local wasm host exposes
  `getLog()`/`replay(entries)` so recordings work offline; `__game.loadReplay`/`requestReplay`/`openSettings`.
- e2e `settings.mjs` (11 checks: local save→open→step reproduces e2-e4; online reconnect + server replay
  record) wired into CI; all 10 e2e suites PASS; 272 unit tests.

## [Unreleased]

### Added — installable PWA + mobile adaptation + game-page fullscreen (landscape-first)
- PWA: `manifest.webmanifest` (name, standalone, start_url ./shell.html, scope ./, theme/background colours,
  landscape-primary orientation, shortcuts for 五子棋/国际象棋/UNO) + generated icons (192, 512, maskable 512,
  apple-touch-icon 180 via `scripts/gen-icons.mjs`, pngjs-only) + `icon.svg`. Both pages link the manifest,
  apple-touch-icon, apple/ mobile-web-app-capable, light/dark theme-color metas.
- `src/pwa.ts`: service worker registration with update toast (`SKIP_WAITING`), `beforeinstallprompt`
  install bar on the shell ("安装到桌面，离线也能玩", dismissible), `appinstalled`, standalone detection.
  `sw.js`: shell cache v2 pre-caches manifest/icons/sw; activation cleans old caches; navigations fall
  back to cached shell.html offline. build-demos copies PWA files + generates icons; gen-manifest app
  version includes sw + manifest.
- Mobile adaptation: safe-area insets on both pages; shell compact top bar (theme select shortened, pills/
  labels hidden, 44px touch targets, single-row session bar, 2-column tiles, full-width lobby buttons);
  game page: slim bar on phones (hud hidden, 44px buttons), room roster as a horizontally scrollable strip
  above the board, floating action menu becomes a bottom-docked pill bar with 46px buttons, Pixi "phone
  camera" zooms the content bounding box to fill the stage, stage sized to the viewport height; landscape
  phone media query (≤520px height) shrinks the bar and lets the board use the full height; portrait
  phones show a "↻ 横屏体验更佳" hint.
- Fullscreen per game: fullscreen button in the game bar (and Ctrl/Cmd+F): real Fullscreen API when
  available, CSS pseudo-fullscreen fallback (iOS Safari); enters landscape lock when supported; hides bar,
  side panel and rotate hint; floating "⤢ 退出全屏" button + Esc to exit; Pixi canvas resizes/redraws.
- e2e `pwa.mjs` (18 checks: manifest/icons/meta/SW/install bar/fullscreen/portrait+landscape phone) wired
  into CI; all 9 e2e suites PASS; 272 unit tests.

## [Unreleased]

### Fixed — local play stuck after the first player's move; local room panel with join & viewpoint switch
- Local play no longer wedges when the turn passes to another seat: the local wasm host can switch its
  active seat (`EngineHost.setSeat`, `createWasmHost`), and the game page shows a LOCAL ROOM panel
  (`?localroom=1`, created from the shell lobby's "创建本地房间（同机多人）"): the creator starts in
  seat 0; empty seats show "空位 ＋加入" (click to add a new local identity created as a session);
  joined seats show "切换" and clicking switches the viewpoint/active seat. Only JOINED seats can be
  viewed (`setActiveSeat` refuses unjoined seats); the viewpoint follows the chosen identity when the
  top-bar session switches to a joined player. Switching seats re-issues the wasm view for that seat, so
  the next player gets a live prompt and can move.
- Direct deep links (`?pack=...&seat=N`, no `localroom`) keep the plain fixed-seat behaviour for tests.
- New e2e `local-room.mjs`: room starts with 1/2 joined, join seat 1 creates 朋友B, switch viewpoint,
  seat 0 moves e2-e4, switch to seat 1 -> live prompt -> e7-e5 -> turn back; unjoined seat cannot be
  viewed. All e2e PASS; 272 unit tests.

## [Unreleased]

### Changed — PixiJS is the only renderer; square full-size boards; hand visibility rules
- Pixi-only rendering: `renderer.ts` no longer draws game objects in DOM. It solves the layout, hands
  the table to `pixi-draw.ts` (always on; `pixi.js` bundled in `games-ui.js`, no `?renderer=pixi` flag,
  `renderer-pixi.js` removed), and keeps only a transparent hit layer (`.unit` boxes with data attrs)
  for clicks/target picking plus the floating pill menu and dashed arrow. All visible drawing (boards,
  grid lines, cells, pieces, cards with textures & rounded frames, seat plates) is on the Pixi canvas,
  styled with the Chogan `--c-*` tokens (warm surfaces, wood chess squares, green legal-target dots/rings).
- Canvas resized exactly to its stage box via ResizeObserver (no CSS stretching) so pieces are true
  circles; every board is square in pixels at a 1600×900 design (chess/reversi/gomoku 675×675 per 8/15,
  xiangqi 607×675 grid, connect4 787×675) and fills the window.
- Hand visibility: in 3+ player games other players' hands are hidden completely and only the COUNT is
  shown on their seat plate (`手牌 N`); only 2-player games show the opponent's hand as card backs.
- Layouts refreshed for all 15 games (bigger boards, larger fans, proper table positions); doudizhu TS
  cards get suits; card textures cached + async redrawn so faces appear on first render; card-back
  stripes clipped; UNO/card labels auto-shrink to fit.
- e2e updated for the Pixi-only model (canvas present & ready, hit boxes, textures served), all 8 e2e
  suites PASS; 272 unit tests.

## [Unreleased]

### Removed — shared-art panel and local .wasm pack loader from the shell
- The two separate entry points ("共享客户端资源…" panel with download/clear, and "加载本地游戏包 (.wasm)"
  drop zone) are gone from the library page, together with the top-bar "全部更新" button. Games are
  downloaded only through the tile's single "下载并开始" action (shared art once + that game's wasm).
- session random-name noun list: replaced a duplicate entry so names stay varied; e2e name regex widened
  for 3-character nouns (猫头鹰). All e2e PASS; 272 unit tests.

## [Unreleased]

### Fixed — stale service-worker cache caused "hash mismatch for themes/light-paper.theme.json"
- Asset cache URLs are now CONTENT-ADDRESSED (`?v=<sha256 prefix>`) via `assetUrl()`, so a changed
  theme/card/wasm always has a new URL and a cache-first service worker can never return an old body for a
  new manifest hash. Old unversioned cache entries are cleaned on update/uninstall; reads use
  `cache:'reload'` when forcing. Verified with a simulated stale cache entry (download succeeds, lobby opens).

## [Unreleased]

### Changed — Chogan-style redesign + one-click download (art + wasm together)
- Design system: replaced the dark navy theme with a Chogan-inspired warm pastel token set (`--c-*`),
  soft surface cards, pill buttons, large radii, warm shadows, light by default with automatic dark via
  `prefers-color-scheme` and a manual toggle (☐◐ in the shell); extra palettes (`PALETTE_THEMES`: slate,
  forest, rose) in `theme.ts`; `DEFAULT_THEME` is now `default-light` with the `--c-*` tokens.
  `light-paper` remains as a downloadable pack; build-demos emits all extra themes as `.theme.json`.
- Library (`shell.html` / `app-shell.ts`): hero + search field + category chips (全部/棋类/卡牌), square
  icon tiles (Chogan `.ch-games--grid` style) with per-game accent colours and inline SVG icons
  (`src/game-meta.ts`, 15 games), status badge on the icon, room lobby moved into a rounded modal with the
  game icon + accent, online/LAN/public rooms in an always-visible panel, local pack loader in a details panel.
- Game page (`games.html` / `games-ui.ts`): Chogan-style game bar (back to library, game icon, title,
  status pill, session switcher, log toggle), play area that sizes the stage to the window, board cells
  with green dot/ring legal-target hints and fixed wood chess squares, themed pieces (red/black/white
  glyphs), soft plates, floating pill action menu, right side column with public room roster + collapsible
  log + tips; responsive (side column hidden on narrow screens).
- ONE download entry per game: wasm packs are only 9.7–36 KB (15 packs = 236 KB; shared art ≈ 1.5 MB), so
  the separate "logic pack" button was removed. Clicking a game (icon or 下载并开始) downloads missing
  shared client art (once, incremental) AND that game's wasm together, with combined progress, then opens
  the lobby. Tile shows the wasm size. `assets.ts` API unchanged (installArt + installLogic).
- e2e: `library` now asserts one entry, combined download (art + that game's wasm only), second game
  reuses cached art; `shell` follows the tile → lobby → game flow. 272 unit tests; all e2e PASS
  (smoke, shell, library, renderer, targeting, chain, gomoku, board-games).

## [Unreleased]

### Added — 4 more board games on the generic engine: Reversi, Connect Four, Xiangqi, Chess
All four are rule-complete TS modules + `.wasm` logic packs with per-step parity vs the TS oracle
(total 15 games, 15 wasm packs). They use the slot/cell primitives from the Gomoku change:
empty cells are view-only proxies (`view.cells`); actions target slots.
- **黑白棋 Reversi / Othello** (`reversi`): 8×8, bracket-and-flip, automatic pass when no legal move,
  disc-count winner. Intent `{type:'place', target: cellUid}`; only legal empty cells are targets.
- **四子棋 Connect Four** (`connect4`): 7×6, drop into the lowest empty cell of a column, 4-in-a-row
  (any direction), full-board draw. Intent `{type:'drop', target: cellUid}` (any cell in a column works).
- **国际象棋 Chess** (`chess`): full legal move generation for P/N/B/R/Q/K, castling (rights + path +
  not-through-check), en passant, auto-queen promotion, check, checkmate, stalemate, 50-move and
  insufficient-material draws.
- **中国象棋 Xiangqi** (`xiangqi`): K/A palace, elephant river + eye block, horse leg block, chariot
  slide, cannon screen capture, soldier forward/sideways-after-river, flying general, self-check filter;
  no legal move loses (checkmate/stalemate).
- Two-step board interaction: prompt step 1 `select` (immediate: clicking a piece fires the select),
  step 2 `move` with `target.kind:'slot'`; `ActionView.immediate` added; pieces become click-through while
  picking a slot destination so clicks reach the cell; the floating menu is hidden during slot picking.
- Renderer: cell `hint` classes (chess light/dark squares, connect4 drop hints), piece colours
  (`piece-red/black/white`) with larger glyphs, no glyph clipping; `SolvedGrid` supports edge lines
  (`grid.edges` for bordered 8×8 boards); grid line loop fixed for odd sizes.
- Layouts for all four games (borders, 8×8/7×6/9×10/8×8 boards, pieces centred on cell centres).
- Library lists 15 games (app shell + build catalogue); server loads 15 wasm packs.
- tests: `test/board-slots.test.mjs` +4 tests (reversi/connect4/xiangqi/chess rules, castling, en
  passant, promotion, fool's mate, xiangqi checkmate) -> 272 unit tests; `e2e/board-games.mjs`
  (chess/xiangqi two-step select->slot flow, reversi flips, connect4 drop, Pixi backend on xiangqi);
  CI runs it; parity gate P1-REVERSI 3/3, P1-CONNECT4 4/4, P1-CHESS 8/8, P1-XIANGQI 6/6, packs 15/15.

## [Unreleased]

### Added — generic board-game primitives (slots, empty cells, Pixi backend) + Gomoku (五子棋)
- Core: `SlotKey`/`Slot`, `Entity.slot`, `AreaDef.shape:'grid'` (+rows/cols). Empty slots are NOT entities:
  `occupant(state,p,zone,slot)`/`slotMap` derive occupancy; `moveToSlot` moves to a slot (displacing any
  occupant). `Target` gains `{kind:'slot', zone, slot}`; `Action` gains `from/to` (same Target union);
  `Effect.move` accepts a Slot; new `Effect.place` creates an entity at an empty slot; snapshots keep slots.
- View/layout: `ItemView` (cards are items; optional glyph/color/slot), `CellView` (`view.cells` — view-only
  clickable cell proxies with stable uid = slot+1, never rules entities). `RegionSource` `{kind:'cells'}`,
  region `grid:{rows,cols,lines,dots}` draws static grid lines/dots; `RegionLayout.center` centres free items.
  `SolvedTable.grids` emitted; cells solved to the same grid coordinates as pieces.
- Presentation: `ActionView.target.kind` adds `'slot'` (targets cell uids, may be EMPTY). Renderer:
  draws grid SVG + cells + pieces/cards (glyph/colour tiles); select/target works on any item/cell, not just
  cards; slots auto-enter target mode; pieces use the same select+arrow flow.
- PixiJS backend (B, both coexist): `src/renderer-pixi.ts` draws the solved table on a PixiJS WebGL canvas
  behind the DOM hit layer (DOM items become transparent ghosts; clicks/arrow/menu unchanged); opt in with
  `?renderer=pixi`; bundled as `renderer-pixi.js`; pixi.js added to dependencies.
- New game: **五子棋 Gomoku** (15×15, 5-in-a-row wins, full-board draw) as TS module + `gomoku.wasm`
  (parity 6/6). Rules: stones are entities with `slot`; view has 225 clickable cells; legal targets = empty
  cells; intent `{type:'place', target: cellUid}`. 11 games in the library; wasm gate P1-GOMOKU 6/6, packs 11/11.
- tests: `test/board-slots.test.mjs` (empty slot/occupant/moveToSlot/place/persist/gomoku rules/layout);
  `e2e/gomoku.mjs` (225 cells, slot targets, two-user 5-in-a-row over the server, Pixi click); CI runs
  renderer/targeting/chain/library/gomoku e2e. 268 unit tests.

## [Unreleased]

### Fixed — one-click download-and-play (no more dead disabled button)
- The game card's play button was disabled until client art was downloaded. It now reads "下载客户端资源并开始":
  one click downloads the shared client art (progress shown on the card), then opens the room lobby; once art
  is installed it becomes "开始游戏" and opens the lobby directly. e2e/library covers it.

### Fixed — real multiplayer playability (found by playing a full UNO match with two browser users)
- renderer: selecting a card now sends BOTH `uid` (single card) and `uids` (multi-select, doudizhu) plus the
  card's `rank`, so UNO / Go Fish / Love Letter / Auto-battler / Hearthstone / Sanguosha intents are accepted
  by the wasm packs (before, only `uids` was sent and single-card games rejected every play).
- renderer: UNO wild cards now show 4 colour buttons (红/黄/绿/蓝) when selected, sending `{color}` with play.
- renderer: game-over banner shows the winner's seat name (from the room roster) instead of "done".
- uno wasm gview: includes the discard-pile top card in `table` so players can see what to match.
- games-ui: join/spectate now actually sends the session display name; seat plates show the room roster's
  names (小明 / 小红) instead of P1/P2 (the wasm view is unchanged).
- shell lobby: per-game seat-count selector (default 2 for multi-seat games) so two friends can play UNO
  without filling all 6 seats.
- verified end-to-end: two independent browser contexts (小明 seat 0, 小红 seat 1) played a complete UNO
  game over the live server using only UI clicks (draws, colour cards, draw2, wild colour pick, win).

## [Unreleased]

### Removed (legacy cleanup — one artifact only)
- Removed the Rust core (`crates/engine-core`, `Cargo.*`), archived examples, and release/publish scripts.
- Removed the generic 2D engine (PixiJS renderer, ECS, editor, player, UI kit, scene/save/i18n/a11y/tween/
  input) and its demos; the product is the card-game engine + 10 games only.
- Removed the old card-battle server (`card-server.ts`) and 三国杀 server (`ss-server.ts`), and the JSON wire
  path — every WebSocket frame is now binary (MessagePack via `@msgpack/msgpack`).
- Removed `pixi.js`; QR now uses the mature `qrcode` library.
- CI now runs typecheck + unit tests + Playwright e2e only.

### Changed
- Server hosts `.wasm` packs only (`wasm-packs/`); TS game modules remain as the parity oracle (`register-all.ts`).
- Public API surface now exposes the card-product modules (32 exports).

## [Unreleased]

### Added — horizontal scaling (P5)
- `src/room-store.ts`: a room is a replayable record stored in a **normalised** schema — `rooms` (metadata /
  version / TTL), `leases` (ownership), `seats` (token + reservation per seat), `events` (append-only accepted
  intents; `msg` JSON is the only free-form column). ONE **Drizzle ORM** layer (`drizzle-orm/sqlite-proxy`
  for `SqliteRoomStore` over `node:sqlite`, `drizzle-orm/pg-proxy` for `PgRoomStore` over `pg`) implements
  the same shared queries for both dialects; only the column types differ. `roomDb(location)` picks by DSN
  (`:memory:` / path / `postgres://…`). Any node rebuilds a room with `create(seed, seats)` + replay events.
- `games-server`: room leases (one owner at a time, expiry for takeover), cross-node takeover on join,
  TTL reaping of idle rooms and expired records (no leak), `verify` message (server-side replay check),
  `GET /health`, `routeRoom(name, nodes)` consistent-hash helper, env `ROOM_DB` (`:memory:` or a file path) /
  `NODE_ID` / `ROOM_TTL_MS` / `ROOM_EXPIRE_MS` / `LEASE_TTL_MS`. Room writes are persisted BEFORE the new
  state is broadcast (durable on failover).

## [Unreleased]

### Added — presentation layer (generic renderer + custom renderers)
- `src/presentation.ts`: the layout DSL (seats: line/ring/duel/grid; zones: fan/row/grid/slot/stack + anchor,
  orderedBy, faceDown) with built-in layouts for all 10 games (`GAME_LAYOUTS`), plus the structured
  `ActionView` shape (select cards / pick a target / payload) and `isLayout`.
- `GameView` gains optional `layout` and structured `prompt.actions` (select/target/payload), still
  backward-compatible with the old `{type,label,needsTarget}` actions.
- `src/renderer.ts`: generic card-table renderer — draws seats in the chosen layout, cards as faces
  (rank/suit/note) or backs, zones in fan/row/grid/stack, chips, and a PromptBar driven by the structured
  actions (select cards, click a seat/card target, send an intent). Per-root selection state persists across
  re-renders. `registerRenderer(id, fn)` lets a polished game take over its own screen (tier 2) while other
  games keep the generic renderer (tier 1) — same GameView + intents for both.
- wasm `gview` now returns the viewer's own hand + a structured prompt/actions for uno, gofish, loveletter,
  doudizhu, holdem, werewolf, autochess, hearthstone (sanguosha already had one); the parity-only `x`
  diagnostic is stripped before a view reaches a client (wasm-module.sanitizeView).
- games-ui rewritten to render via renderer.draw() (transport-agnostic raw intents; local/remote glue).
- tests/e2e: new e2e/renderer.mjs (layout DSL applied, card faces, bidding buttons, select+play shrinks the
  hand, seat target picking for gofish, custom renderer takeover + fallback per game); parity harnesses
  register TS games via register-all (not the wasm-only server). Engine 255 pass; build.sh 17 PASS.

## [Unreleased]

### Added — layout solver (region tree DSL) + per-game table layouts
- `src/layout.ts`: a pure layout SOLVER — `TableLayout` = a tree of rectangular REGIONS (normalized 0..1,
  nested/scaled), each with `source` (table / seat zone / allSeats flatten / seat info), `layout`
  (row/grid/fan/stack/free x-y-z/ring + sortBy fields), `item` (shape card/rect/roundRect/circle/capsule/
  polygon/plate, size, faceDown, rotateField, zField) and `z` (paint order). `solveTable(view, layout)`
  returns positioned draw items (pure, unit-tested). `free` places by data x/y fields (2D) and zField;
  `sortBy` orders by a data field (e.g. pos); region/`item` z and nested z inherited.
- `GAME_TABLE_LAYOUTS`: explicit region trees for the 10 games (hearthstone has enemy/my hero, hand, board,
  weapon, secret, deck regions with z; doudizhu line seats + bottom + fan hand; autochess grid board by pos
  + shop; etc.). `tableLayoutFor(id)` resolves the tree, falling back to `tableLayoutFromSimple`.
- renderer.ts now consumes the solver: draws the solved items as absolutely-positioned units in a scaled
  design box (shapes, face/back, rotation, z, selection/target, plate seat targets); prompt bar unchanged.
- games.html CSS for the scaled stage + unit shapes.
- wasm gview: blackjack now returns its hand + dealer cards (hidden hole card as a back) + a rank label;
  hearthstone adds zones 英雄/武器/奥秘/牌库 + own hand; sanguosha adds zones 装备/英雄.
- tests: layout.test (nested rects, sortBy, z order, free x/y/z, shapes/faceDown/plate, all 10 games solve);
  e2e/renderer updated to the solver DOM; e2e/screenshots captures all 10 games -> docs/screenshots/*.png.
  Engine 261 pass; build.sh 17 PASS; smoke + renderer e2e PASS.

## [Unreleased]

### Added — card-face textures (real playing-card art) + UNO colour tint
- `engine-ts/assets/cards/`: 54 playing-card PNGs + back (MIT, hayeah/playing-cards-assets) shipped with the
  demo (build-demos copies them to examples/ts-games/cards).
- renderer.ts: `cardImageFor(suit,rank,name)` maps a card to ./cards/<rank>_of_<suit>.png (face cards, jokers,
  single-letter s/h/c/d and glyph suits); card backs use ./cards/back.png; non-standard cards fall back to the
  text face; UNO red/yellow/green/blue cards are colour-tinted.
- wasm gview now includes a suit for blackjack, doudizhu, holdem, gofish (holdem from cardS; others
  deterministic) so the art maps; parity harnesses still PASS.
- e2e/renderer asserts each hand card has a face texture + the image is reachable; screenshots refreshed.

## [Unreleased]

### Changed — targeting model: legal targets from the game, no min/max, chained steps
- `GameView.prompt.chain = { step, total }` marks a sequential multi-step choice; the game issues one prompt
  per step with that step's legal `target.targets`, the client auto-enters target mode per step, and
  `step > 1` offers "撤回上一步" which sends `{type:'undo'}` (nothing applies until the last step).
- Removed `target.min/max` — targeting is ONE target per step (multi-pick within one set is not modelled).
  `select.min/max` stays (choosing how many cards to play, e.g. doudizhu 1..20).
- Renderer: legal targets are highlighted (dashed green) and only those are clickable; red dashed pointer
  arrow persists; the bottom prompt bar was replaced by a floating action menu next to the selected card;
  pure-target prompts auto-enter target mode.
- tests/e2e: e2e/targeting (legal target set + arrow + fire + werewolf only legal seats), e2e/chain
  (synthetic 2-step chain: auto-enter, pick intent, step 2 undo -> {type:'undo'}).

## [Unreleased]

### Added — public room browser, in-room roster, random session names, same-origin hosting
- Public room list: `games-server` exposes `GET /rooms` (CORS `*`), listing each room's game, capacity,
  and joined players (seat, name, online). The shell page has a "公共房间" panel (refresh + join/spectate).
- In-room roster: server broadcasts a `room` control frame with `members` (name/online per seat) on
  join/leave/reconnect; the game page shows `#roommembers` with everyone who joined.
- `RoomRecord.names` persists seat display names (SQLite + PostgreSQL `names` column, ALTER migration).
- Sessions get random display names on creation (`randomName()`, e.g. 坚定猎鹰53); initial session too.
- Same-origin hosting: `games-server` serves the static web app when `GAMES_STATIC_DIR` is set
  (path traversal guarded, mime map, `/` -> `shell.html`), so pages, `/rooms` and WebSocket share one
  origin. Front-end defaults to `ws(s)://location.host/` / `location.protocol//location.host/`.
- e2e/library: covers random session names, in-room public roster, and the public room list.

### Added — game library downloads split (art vs logic), room lobby, multi-session play
- Downloads split by purpose: clicking a game's "下载" installs only the shared CLIENT ART (cards/themes);
  the game LOGIC PACK (.wasm) is a separate per-game download (needed only for local/offline play, replays,
  or hosting a local server). Online play works with art only. `assets.ts` now has installArt / installLogic
  (incremental per file), uninstallArt / uninstallLogic, and statusFor() -> canPlayOnline / canPlayLocal.
- Clicking a game opens a LOBBY: create/join a room (auto room name), online / local / spectate, then join.
- Sessions (`src/session.ts` + top-bar switcher on shell & games pages): one browser can keep several
  identities, each with its own seat token per server+room, so several seats in the same room or different
  rooms (friend battles / self-simulation). Switch/create session re-joins as that identity.
- e2e/library rewritten: art-only download (no wasm), logic pack separate download, lobby on click,
  two sessions in the same room get seats 0 and 1, switching session re-seats its own seat.

## [0.2.0] - 2026-12-15

### Added
- **Persistence** (`src/save.ts`): `SaveManager` with versioned envelope (`SAVE_VERSION`), `MemoryStorage`
  + `localStorage` backends, `migrate()` (v0→v1, rejects newer/unknown versions), `loadInto` with
  `keepTag`. Covered by `test/save.test.mjs`.
- **Remappable input** (`src/bindings.ts`): `KeyBindings` maps physical keys → named actions, runtime
  `setKeys`/`addKey`/`removeKey`/`reset`, JSON round-trip; `Input.action()`/`Input.rebind()`. Covered by
  `test/bindings.test.mjs`.
- **API-surface snapshot test** (`test/api-surface.test.mjs` + `test/api-surface.json`) enforcing the
  stability contract; regenerate with `e2e/update-api-surface.mjs`.
- **Robustness tests**: `fitScale` viewport math, 5000-entity perf smoke, dt-hitch clamp, accumulator
  stability; `Game.fitStage`/`Game.watchResize` + e2e resize assertion.
- **Frame-loop logic** extracted to `src/logic.ts` (`accumulatorSteps`/`advanceFrame`/`runStepLoop` with
  error isolation) and unit-tested.

### Player canvas selection + rebind announcement via aria-live
- The scene player now announces canvas **selection** through its `#player-status` aria-live region
  ("Selected hero.") and **rebind** actions through that same region as a transient message
  ("Rebound right to l"), localized — not only via the visible confirm line. e2e asserts the status updates
  on a real canvas selection and that a rebind is announced, on the dev page and ts-player-prod.

### Keyboard stepper nudge + network mid-move disconnect
- The editor now supports **keyboard nudging** of the selected entity (Arrow keys move it 1px; Shift+Arrow
  pushes an undo step) — the keyboard equivalent of the X/Y steppers. e2e asserts ArrowRight/Left change X
  (300 -> 301 -> 300) without the mouse, on dev and [editor-prod].
- e2e covers a **network disconnect mid-move**: the server drops the socket as soon as the client's move
  arrives (before sending state); the client sees onClose (closes>=1, open=false), authoritative state is not
  corrupted (undefined), and send() afterwards returns false without throwing. Asserted on dev and the
  minified ts-uikit-prod net-demo bundle. net-demo exposes an errors counter too.

### Inspector numeric steppers + card-game win/lose restart coverage
- e2e asserts the editor inspector's numeric −/+ steppers are pointer-operable and update the selected
  entity's value (click '+' -> X 300->301, '-' -> back to 300). Exposes selectedPos.
- e2e asserts the card-game win → restart path: force over='win', press Enter, and the game resets (over
  cleared, HP 30/30, turn back to player) with the aria-live status reflecting the new game.
- Covered on the dev pages AND [editor-prod] (stepper) / [cardgame-prod] (restart) minified bundles.

### Editor export dialog Copy button clicked end-to-end
- The editor export modal's mirrored **Copy** button is now clicked and verified: it writes the scene JSON to
  the clipboard and shows the localized "Copied to clipboard" flash. e2e stubs `navigator.clipboard.writeText`
  to capture the write and asserts both the clipboard payload (contains entities) and the flash, on the dev
  page and ts-editor-prod. Exposes flashText for the assertion.

### Dialog mirror buttons actually drive the canvas action (click → result)
- The visually-hidden DOM dialog buttons were previously only focused/Tabbed — now the e2e CLICKS them and
  asserts the real canvas result: UI-kit mirror **OK** closes the modal and records `modalResult === 'OK'`
  (and **Cancel** records 'Cancel'); editor mirror **Close** clears showImport/showExport, and **Load**
  actually performs the import (a ClickedImport entity appears). Demos expose modalResultValue.
- Covered on the dev pages AND ts-uikit-prod (OK records result) / ts-editor-prod (Close clears state)
  minified bundles.

### Meaningful multi-button dialog cycle + exact focus restore
- The editor dialog mirror now has **two focusable buttons** (Copy/Load primary + Close) so Tab/Shift+Tab
  actually **cycle across elements** (not a trivial single-button loop). e2e asserts Tab moves Copy->Close,
  wraps forward back to Copy, and Shift+Tab cycles back to Close — on dev and [editor-prod].
- Focus-restore is now asserted to return to the **exact previously-focused element** (a known anchor
  button focused before opening), verified by identity after Escape — for both the UI-kit and editor dialogs,
  on dev (UI-kit also on prod via the same mechanism).

### Stronger dialog-a11y assertions (Shift+Tab wrap, real state close, focus restore)
- Extended the dialog e2e to assert the full keyboard + state contract, not just forward Tab / "hidden":
  Shift+Tab wraps backward and stays inside the dialog; after Escape the underlying **canvas modal state is
  genuinely cleared** (`[uikit] isModalOpen === false`, `[editor] showImport===false && showExport===false`);
  and focus is restored **outside** the dialog. Demos expose isModalOpen / modalState / focusInsideDialog.
- Covered on the dev pages AND ts-uikit-prod / ts-editor-prod minified bundles.

### Escape-to-close + Tab focus trap for canvas modal dialogs
- Both the editor (`#editor-dialog`) and UI-kit (`#uidemo-dialog`) canvas-modal DOM mirrors now support
  standard dialog keyboard a11y: **Escape closes** the modal (and restores focus), and **Tab / Shift+Tab is
  trapped** within the dialog's focusable buttons (wrapping at the ends) while it is open. The mirrors expose
  real focusable buttons (Cancel/OK for the UI kit; Close for the editor) that mirror the canvas controls.
- e2e asserts Tab keeps focus inside the dialog and Escape closes it + hides the dialog, on the dev pages AND
  ts-editor-prod / ts-uikit-prod minified bundles.

### UI-kit canvas modal gets a DOM dialog mirror + focus management
- The UI-kit demo's canvas-drawn modal now mirrors as a visually-hidden DOM dialog (`#uidemo-dialog`):
  `role="dialog"`, `aria-modal="true"`, and an `aria-label` from the localized modal title, shown only while
  it is open. On open, focus moves into the dialog (remembering the prior focus); on close it hides and
  restores focus. Matches the editor modals' semantics.
- e2e asserts the dialog role/aria-modal/label, that focus moves into it on 'Open modal', and that it hides
  on close — on the dev page AND ts-uikit-prod minified bundle.

### Announce UI-kit toasts/modal results; editor dialog semantics
- UI-kit toasts and modal results are now announced through the existing `#uidemo-status` aria-live region
  (localized statusToast / statusModal), as a transient message that overrides the value summary for ~2s.
- The editor's canvas import/export modals now expose dialog semantics via a visually-hidden DOM mirror
  (`#editor-dialog`): `role="dialog"`, `aria-modal="true"`, and an `aria-label` from the localized modal
  title, present only while a modal is open (export/import are now mutually exclusive).
- e2e `[aria toast/modal]` asserts the toast + modal-result announcements and the editor dialog
  role/aria-modal/aria-label, on the dev pages AND [uikit-prod] / [editor-prod] minified bundles.

### Screen-reader status regions for player + UI-kit widgets
- Extends canvas screen-reader coverage to the remaining demos: the scene player has a polite aria-live
  region (`#player-status`) announcing scene-loaded / entity count / current selection (localized), updated
  when the selection changes; the UI-kit demo has one (`#uidemo-status`) announcing slider/checkbox/dropdown
  values (localized), updated on widget changes. e2e `[aria status player+uikit]` asserts the region
  role/aria-live and that the text updates on a real action (player entity select; uikit slider change), on
  the dev pages AND [player-prod]/[uikit-prod] minified bundles. All four demos now announce canvas state.

### Screen-reader status region for canvas content
- Canvas-drawn demos now expose a polite aria-live region summarising their state: the card game
  announces turn / your HP / enemy HP / hand / board size (`#cardgame-status`), updated when state changes;
  the editor announces the current selection + entity count (`#editor-status`), updated on select/place/
  delete. Both are localized. This gives screen-reader users a text representation of canvas-only content,
  not just the DOM overlays.
- e2e `[aria canvas status]` asserts the region's role/aria-live and that its text updates on a real action
  (card play changes hand→board; editor select changes the summary), on the dev pages AND the
  [cardgame-prod]/[editor-prod] minified bundles.

### ARIA / screen-reader coverage for DOM overlays
- The UI-kit DOM text input now carries proper ARIA: `role="textbox"` + a localized `aria-label`
  (new `ariaLabel` textInput option; ui-demo passes the localized "name" label). The player confirmation
  line is a polite live region (`role="status"`, `aria-live="polite"`, `aria-atomic="true"`) so save/rebind
  confirmations are announced to screen readers.
- e2e `[aria overlays]` asserts the input's role+aria-label and the player live-region attributes + that the
  live text updates on save, on the dev pages AND ts-uikit-prod / ts-player-prod minified bundles.

### Locale persistence across reload
- `I18n` gains optional persistence: `storageKey` (+ injectable `storage` `LocaleStorage`). On construction it
  restores a persisted locale if valid (else initial/base); `setLocale` writes it back. Defaults to
  localStorage in the browser and is a no-op without a storageKey. All four demos use
  `storageKey: 'easy-engine:locale'`, so the chosen locale (and RTL direction) survives a page reload.
- +5 unit tests (persist on setLocale, restore on construct, ignore unknown stored locale, no-op without
  storageKey, survive simulated reload with RTL). e2e `[locale persistence]` sets Arabic, reloads, and
  asserts locale+rtl survive — on the dev page and ts-uikit-prod. Unit tests 148 -> 153.

### UI-kit demo fully localized (live values, modal, dropdown, toast)
- The UI-kit demo's remaining hardcoded English is localized (en/zh/ar/ja/de): the live-values panel row
  labels (Hover/Loop/Quality/Name/Modal + preview-bar), the toast text, the modal title/body + Cancel/OK
  buttons, the 'Button clicked!' message, and the dropdown option labels (Low/Medium/High/Ultra). The
  rendered canvas rows now use the localized labels (e.g. 悬停: 0.60 / 画质: 中). Exposes liveLabels/
  modalStrings/dropdownOptions/toastText/renderedRows/setLocale for tests. e2e asserts all of these in zh on
  the dev page and ts-uikit-prod.

### Wire the last residual editor/player strings
- Remaining hardcoded English UI chrome is now localized: the editor's **New** button (was a literal), the
  **Lang** toolbar button (which had been lost in an earlier edit and is restored via `this.t('lang')`), and
  the **Content presets** label above the preset buttons. The player's **Lang** button label and the
  scene-load-failure message are localized too (`loadFailed {src}/{err}`), with the i18n instance hoisted
  above the fetch so the error path can translate. An audit confirms no residual hardcoded English chrome
  remains in editor/player. e2e asserts zh 新建/语言/内容预设 on dev + [editor-prod] and the player Lang
  button → ja 言語.

### Inspector labels localized + NetClient backoff jitter
- The editor inspector's numeric field labels (Radius / Alpha / Size / Text Z) are now localized
  (en/zh/ar/ja/de) alongside the previously localized modal/toast/inspector strings. e2e asserts they
  render in zh (圆角/透明度/字号/文字层级) on the dev page and [editor-prod] minified bundle.
- NetClient backoff gains optional **jitter** (`jitter` fraction + injectable `rng`) to de-synchronise
  reconnecting clients; 0 = exact exponential (unchanged default). +4 unit tests: jitter=0 exact, jitter
  reduces by up to jitter*delay (deterministic rng), never negative/zero and stays bounded, and jitter
  respects maxBackoffMs cap. Unit tests 144 -> 148.

### Complete editor + player localization (modals, toasts, confirmations)
- The editor's remaining user-facing strings are localized across en/zh/ar/ja/de: import/export modal
  titles + hint, Copy/Close/Load buttons, the "Copied to clipboard" / "Imported N entities" / "New scene" /
  "Placed X via keyboard" flash messages, the parse-error prefix, and the inspector labels (Select an
  entity / or use Place / Name / Texture / Color / Content / Delete / "N entities").
- The player's save + rebind confirmations are localized (a confirmation line): `Saved slot "{slot}"` and
  `Rebound {action} to {keys}` with RTL direction. e2e asserts the editor modal strings (copy 复制 / close
  关闭 / import 导入… / del 删除) and the player save ("已保存存档 …") + rebind ("已将 right 重新绑定到 l")
  confirmations localize to zh on the dev pages AND `[editor-prod]` modal strings on the minified bundle.

### Editor + player localization; NetClient frame validation + backoff/retry
- i18n wired into the **editor** (toolbar: Select/Place/Undo/Redo/Export/Import/New + Inspector title, with a
  `Lang` button cycling en/zh/ar/ja/de) and the **player** (the hint line + a DOM Lang button; RTL sets the
  hint's `direction`). e2e asserts editor toolbar localizes (zh 选择/导出/属性, ja 選択) and the player hint
  localizes (zh, Arabic with dir=rtl) — on the dev page AND `[editor-prod]` minified bundle.
- NetClient gains **frame validation** (`validateState` predicate; non-state/invalid frames rejected via
  onError, state unchanged) and **auto-reconnect with exponential backoff** (`autoReconnect`, injectable
  scheduler). +5 unit tests (validation reject/accept, malformed/non-state report, backoff growth, cap,
  close disables retry). Unit tests 139 -> 144.

### Card-game localization + perf-gate flakiness fix
- i18n wired into the card game (not just the UI kit): the End Turn button, enemy/you labels, HP/mana,
  turn status, and win/lose/restart text are localized (en/zh/ar/ja/de, ar RTL) with an `L` key to cycle
  locale. e2e asserts the localized End Turn renders in zh (结束回合) and Arabic (إنهاء الدور) on the dev
  page AND on ts-cardgame-prod, plus enemy/you labels localize.
- Perf-gate regression factor raised 2.5x -> 4x: the trailing-window baseline can dip to a very fast
  historical sample, so 2.5x produced false failures under normal CI/local machine variance; 4x still
  catches genuine regressions while removing the flake.

### NetClient failure paths + reconnect coverage
- NetClient error/reconnect paths are now exercised. Unit tests (mock WS, +8): onOpen/onClose fire and flip
  `open`; `send()` returns false before open and after close; authoritative `{type:'state'}` frames applied
  and non-state/malformed frames ignored; reconnect (a fresh `connect()`) re-applies authoritative state;
  factory throw -> onError with no open. e2e [network round-trip] also drives it against the real ws
  server: server drops the socket -> client closed + send returns false; reconnect re-establishes
  (opens 2, closes 1) and re-applies state.

### Broader locale coverage (ja + de; en/zh/ar/ja/de)
- The UI-kit demo's locale toggle now cycles en -> zh -> ar -> ja -> de with full tables for Japanese and
  German. +3 i18n unit tests (ja translate/interpolate LTR, de translate/interpolate LTR, switching ja/ar/de
  doesn't disturb rtl detection) -> 131 tests. e2e asserts each locale's title renders with the right
  direction/alignment on BOTH the dev page and ts-uikit-prod: ar RTL right-aligned, ja and de LTR
  left-aligned.

### Deeper prod-bundle interaction parity
- Extended minified-bundle coverage so all four prod bundles are driven across the interaction surface:
  `[cardgame-prod]` keyboard '1' card play + audio synthesis (unlocked, oscillators), `[uikit-prod]`
  Arabic RTL right-alignment (anchorX 1, align 'right', x near right edge) in addition to keyboard slider /
  i18n toggle / dropdown+checkbox touch, `[editor-prod]` import->export, `[player-prod]` animation, plus
  `[uikit-prod]` network round-trip. Reduces the dev-vs-prod parity gap to the minified builds.

### RTL rendering in a demo + network round-trip on a minified bundle
- Text gained an `align` field (plumbed through ecs/render/ui-kit). The UI-kit demo now has an Arabic
  locale in its toggle (en -> zh -> ar) that renders **direction-aware**: RTL titles are right-aligned
  (anchorX 1, align 'right') at the right edge. e2e asserts Arabic script renders, `direction==='rtl'`,
  and the title is right-aligned at the right edge.
- The network round-trip also runs against the **minified** bundle: `ts-uikit-prod/net-demo` (bundled by
  bundle.sh) connects to an in-process ws server, sends a move, and applies authoritative state
  (score/board) — proving the minified build speaks the same protocol.

### Network round-trip + RTL i18n
- `net.ts`: `NetClient` — server-authoritative WebSocket client (connect, send moves, apply `{type:'state'}`
  into a handler); injectable WS factory for tests/Node. `net-demo` page connects and drives it.
- e2e `[network round-trip]`: an in-process `ws` server (authoritative state) + the demo page connect,
  send a `play` move, and assert the authoritative update is received and applied (score/board advance).
- i18n: added RTL support (`direction`/`isRTL`, configurable rtl locales) + an Arabic locale; 3 new unit
  tests (Arabic translate/interpolate, direction rtl/ltr, custom rtl list). API surface +1 (`NetClient`).

### More prod-bundle coverage (animation, touch widgets, import/export)
- Added minified-bundle assertions for previously dev-only/thinner paths: `[player-prod]` sprite animation
  advances its frame (0->1); `[uikit-prod]` checkbox and dropdown via `pointerType:'touch'` (checkbox
  toggles, dropdown selects 'Ultra'); `[editor-prod]` full import -> export flow (imports ImportedA/B and
  the imported entity survives serialize). Proves the production builds are functionally equivalent for
  animation, touch on canvas widgets, and editor import/export.

### New interaction paths proven on minified bundles
- The build-verification e2e now exercises the newly added interaction paths against the **minified,
  tree-shaken prod bundles** too (not just the dev pages): cardgame-prod touch drag-play (pointerType
  'touch', board 0->1), editor-prod keyboard place ('p', 2->3) + Ctrl+Z undo (3->2), uikit-prod keyboard
  slider (0.60->0.65) and i18n toggle (en->zh). Confirms the production builds are functionally equivalent
  for touch, keyboard, and i18n.

### Editor name input + wider contrast coverage
- The editor's DOM name `<input>` is now driven end-to-end: e2e focuses it, commits a new name via a real
  `input` event, asserts `selected.name` becomes "Boss", and that the rename survives export/serialize.
  Fixed the inspector to skip world interaction while a DOM input is focused (clicking the name field no
  longer deselects), and `textInput` now treats the focused field's value as authoritative.
- Extended a11y contrast tests (now 14): textDim/panel, white/primary (AA normal), white/primaryHi (AA
  large), danger/bg and good/bg all meet WCAG AA at their applicable thresholds.

### UI-kit keyboard + touch operability
- Canvas-drawn UI-kit widgets are now keyboard-operable (were pointer-only): a focus model in `Ui`
  (Tab cycles focus; `focus(id)`/`focusedId`), slider adjusts with Arrow keys (step-aware), checkbox
  toggles with Space/Enter, dropdown changes with Arrow keys and opens with Enter/Space. `Input` gained a
  per-frame `pressedKeys` edge list for widget nav. Touch already flows through pointer events. e2e
  `[uikit keyboard+touch]` asserts slider ArrowRight/Left, checkbox Space, dropdown ArrowDown, and a
  `pointerType:'touch'` slider drag (0.60 -> 0.95).

### Editor keyboard + touch operability
- The scene editor's canvas controls are now keyboard- and touch-operable: `p` places the palette entity
  at the cursor, `[`/`]` cycle the palette, `Delete` removes the selection, `Ctrl+Z`/`Ctrl+Y` undo/redo.
  Fixed the undo/redo model to capture the live state (redo now correctly re-applies an undone place).
  e2e `[editor keyboard+touch]` asserts real keydown place (count 2->3), Ctrl+Z (3->2), Ctrl+Y (2->3),
  a `pointerType:'touch'` drag moving the selection, and Delete (3->2). Input.setPointerCapture is now
  guarded (synthetic/expired pointer ids no longer throw).

### Touch-input e2e
- Added a real touch path test: e2e `[touch input]` dispatches synthetic PointerEvents with
  `pointerType: 'touch'` (pointerdown/move/up) to drive drag-play and drag-attack, and asserts the canvas
  received only `pointerType === 'touch'` (so it exercises the touch path, not mouse). Previously all e2e
  input was page.mouse only.

### Rolling performance trend gate
- Perf tracking is now trend-based, not a single frozen number: `e2e/perf-gate.mjs` appends each run to
  `perf/history.jsonl` and gates against the **trailing-window median** (last 10) x a 2.5 regression
  factor, falling back to the seed `perf/budget.json` on the first run. `src/trend.ts` (median,
  trailingWindow, trendBaseline, withinRegression) has 9 unit tests. Verified enforcement: injecting a
  too-fast baseline history makes the gate FAIL; restored history PASSes. CI persists
  `perf/history.jsonl` is committed back to git by a CI step (bot author, [skip ci], guarded against
  re-trigger) and CI asserts the entry count grows beyond the committed seed -- durable across fresh
  runners / PRs / cache eviction, unlike a branch-scoped actions cache.

### Canvas-control accessibility (keyboard + touch targets)
- The card game (canvas-drawn controls) is now keyboard-operable and touch-sized: number keys 1-9 play
  the matching hand card, E/Space end the turn, Enter/Space restart when the game is over. The End Turn
  button was enlarged to 116x44 (>= WCAG 44px). The game exposes endTurnButtonRect()/handCardRects()/playHandIndex()
  for assertions. e2e [canvas a11y] asserts End Turn and every hand card meet 44px at rendered size, that
  pressing 1 plays a hand minion, and that e ends the turn.

### Internationalization
- **i18n** (`src/i18n.ts`): `I18n` string tables with base-locale fallback, {placeholder} interpolation,
  runtime `setLocale` (+onChange listeners), `extend`/`has`. 11 unit tests. The UI-kit demo has a language
  toggle (EN/中文); e2e `[i18n]` asserts the localized title switches (`easy-engine · UI kit` ->
  `easy-engine · 界面套件`) and the locale flips en->zh. API snapshot -> 41 exports.

### Accessibility + performance budget
- **a11y** (`src/a11y.ts`): WCAG 2.1 contrast math (`contrastRatio`/`meetsAA`), `relativeLuminance`,
  touch-target sizing (`MIN_TOUCH_TARGET = 44`, `meetsTouchTarget`). 10 unit tests incl. the real
  DefaultTheme (text/panel contrast 13.71:1). e2e `[accessibility]` asserts the UI-kit DOM <input> is
  focusable + Tab-reachable, the theme meets AA, and touch helpers classify correctly.
- **Performance budget gate** (`e2e/perf-gate.mjs` + `perf/budget.json`): measures median/p95 per-step
  time for 2000 entities over 600 frames and asserts against a committed baseline x a 2.5 margin; a
  dt-hitch clamp check. Wired into CI. Verified enforcement (tight budget fails; restored passes).

### Verified end-to-end
- The **scene player** now uses `SaveManager` (auto-restores a saved slot on load; `save/clearSave/hasSave`)
  and `Input.rebind` (movement via named actions). e2e asserts: rebinding `right` to `l` moves the hero
  while the old key stops working, and save -> page reload -> world restored (hero at saved coords).

### Changed
- Root README now declares **engine-ts** the shipped/primary engine; the Rust `engine-core` + wasm
  examples are marked **legacy/archived** (`legacy/README.md` + per-dir `LEGACY.md`), still built in CI as
  `core-legacy` so they don't rot.

### Removed
- Dead Lua/wasm card-experiment files and the old `examples/cardgame/` prototype (superseded by
  `ts-cardgame`).

## [0.1.0]

- Initial engine-ts: typed ECS (`ecs`), scene JSON (`scene`), tweening (`tween`), pointer+keyboard input
  (`input`), PixiJS renderer (`render`), game lifecycle (`game`), WebAudio SFX (`audio`), immediate-mode
  UI kit (`ui-kit`), card-battle game, scene editor, scene player, UI-kit demo; esbuild production
  bundles + source maps.
