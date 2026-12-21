# `tools/train` — Python trainer for engine-ts AI

Train a policy for any of the 15 engine-ts games with **one generic trainer**. Rules, legal actions and
observations are NOT re-implemented in Python: the trainer spawns **Node rollout workers**
(`engine-ts/src/cardengine/ai/rollout.ts`) that load the same `.wasm` pack the server ships, run complete
episodes in-process with the current policy (TS `PolicyNet`), and only exchange **one message per batch of
episodes** with Python. There is no per-step RPC and no Python wasm host.

```
 Node rollout workers ×N (same .wasm pack, in-process PolicyNet inference) ──samples (states/cands/actions/logp/value/return)──▶ Python PPO learner (PyTorch)
        ▲                                                                                                                        │
        └──────────────────────────── .policy weights synced each PPO iteration ◀───────────────────────────────────────────────┘
```

- **Device-agnostic**: `--device auto` picks `cuda` → `mps` → `cpu` (only the PPO update runs on the
  device; rollouts are CPU/Node). Small MLPs train fine on CPU; GPU helps when the network/batch grows.
- **Self-play + opponent pool**: all seats share one policy; `--opponent` pins specific seats to a built-in
  bot (`random` / `heuristic` / `search`), `--opponent-pool` mixes bots in per episode.
- **Model** (`model.py`): `mlp` mode (state MLP + per-candidate encoder + pointer head, for cards/text
  games) or `conv` mode (3×3 conv trunk over the 4 board planes + 1×1 cell head, AlphaZero-style logits per
  board cell, for grid games).
- **Export** (`export_policy.py`): compact binary `.policy` (`EEPN` header + float32 weights) loaded by the
  TS `PolicyNet` (rollout workers, `PolicyBot`, and later server/browser bot seats). No ONNX runtime needed.

## Files

| file | purpose |
| --- | --- |
| `rollout.py` | `RolloutPool` / `Worker` — parallel Node rollout workers (batch RPC, variable-K samples, board planes). |
| `model.py` | PyTorch policy networks (mlp / conv), mirrors TS `PolicyNet` bit-for-bit. |
| `ppo.py` | Masked PPO self-play trainer (rollouts → updates → sync → eval). |
| `export_policy.py` | Checkpoint `.pt` → `.policy` binary for TS inference. |
| `eval_policy.py` | Evaluate a `.policy`/`.pt` (or random baseline) vs built-in bots via the rollout workers. |
| `bench_train.py` | Rollout/update timing benchmark. |
| `smoke.py` | Torch-free plumbing check (numpy only) through the rollout worker. |
| `requirements.txt` | `torch`, `numpy`. |

## Prerequisites

```bash
# 1. Build engine-ts (worker: dist/cardengine/ai/rollout.js)
cd engine-ts && ./node_modules/.bin/tsc
# 2. Build or reuse the wasm packs (wasm-poc/wasm-packs/<game>.wasm)
cd ../wasm-poc && bash build.sh
# 3. Python deps (pick the torch wheel for your accelerator)
python3 -m pip install -r tools/train/requirements.txt
```

## Quick start

```bash
# plumbing check (no torch needed)
python3 tools/train/smoke.py --game gomoku --pack wasm-poc/wasm-packs/gomoku.wasm --workers 2

# 五子棋: conv trunk over the 15×15 board, 4 parallel Node workers
python3 tools/train/ppo.py --game gomoku --pack wasm-poc/wasm-packs/gomoku.wasm \
    --conv 32,32 --workers 4 --updates 60 --episodes 16 --eval-every 10 \
    --out tools/train/out/gomoku.pt

# 斗地主: MLP pointer policy, opponent pool (random + heuristic)
python3 tools/train/ppo.py --game doudizhu --pack wasm-poc/wasm-packs/doudizhu.wasm \
    --workers 4 --updates 80 --episodes 24 --opponent-pool random,heuristic --eval-every 10 \
    --out tools/train/out/doudizhu.pt

# export to the TS-runnable binary and evaluate
python3 tools/train/export_policy.py --model tools/train/out/gomoku.pt --out tools/train/out/gomoku.policy
python3 tools/train/eval_policy.py --game gomoku --pack wasm-poc/wasm-packs/gomoku.wasm \
    --policy tools/train/out/gomoku.policy --opponents random,heuristic --games 40
```

Any game works the same way (`--game doudizhu`, `uno`, `chess`, …); omit `--pack` to train against the TS
rules modules; add `--seats N` to override the table size.

## Observation / action contract (v3)

- Observation: `Float32Array(OBS_DIM=8127)`, `OBS_VERSION=5`, masked per seat (`observation.ts`):
  state block `[0:313]` (turn, seat, hand rank histogram + card hashes, table, seats, chips, prompt) +
  candidate features `[313 : 313+225*12]` (12 floats per candidate: type, pass/end, play-like, card count,
  target, rank, guess/value, present, max/min rank, distinct ranks, board slot) + candidate mask `[..+225]`.
- Board games additionally use the 4×15×15 spatial planes (`boardObserve`): my pieces, opponent pieces,
  legal candidate cells, valid cells; conv mode gathers cell logits at each candidate's board slot.
- Actions: candidates are the prompt DSL expanded to intents (+ per-game hints); the policy scores one logit
  per candidate (capped at `MAX_CAND=225`). Rejected hint actions fall back to the next candidate.
- Rewards: `+1` winner, `-1` losers, `0` draw; terminal only.

## Notes

- `MAX_CAND=225` covers a full 15×15 board (五子棋), so no legal move is ever truncated.
- Training `.pt` checkpoints and `.policy` exports go to `tools/train/out/` (git-ignored).
