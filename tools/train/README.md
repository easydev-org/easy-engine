# `tools/train` — Python trainer for engine-ts AI

Train a policy for any of the 15 engine-ts games with **one generic trainer**. Rules, legal actions and
observations are NOT re-implemented in Python: the trainer spawns the engine's Node **AI worker**
(`engine-ts/src/cardengine/ai/worker.ts`), which loads the same `.wasm` pack the server ships and exposes
the `GameEnv` loop (`reset / step / step_bot`, masked `Float32` observation, candidate list).

```
 CPU workers (Node + packs/<game>.wasm, EngineEnv) ──obs/mask──▶ rollout buffer ──▶ GPU learner (PyTorch, masked PPO)
            ▲                                                                               │
            └────────────────────── policy weights (updated each PPO iteration) ◀───────────┘
```

- **Device-agnostic**: `--device auto` picks `cuda` → `mps` → `cpu`. The environment runs on CPU (wasm);
  the policy update runs on the selected device. For the small MLPs these games need, CPU training is
  already practical; GPU helps with larger networks / bigger batches.
- **Self-play**: every seat shares one policy. `--opponent random` (or `heuristic`) controls chosen seats
  with a built-in bot for a fixed opponent pool.
- **Export**: `export_onnx.py` writes ONNX (+ `*.meta.json` with `obsVersion`/`obsDim`), ready for
  `onnxruntime-node` on the server or `onnxruntime-web` (WASM/WebGPU) in the browser.

## Files

| file | purpose |
| --- | --- |
| `env.py` | `EngineEnv` — Python RPC client for the Node AI worker (decodes obs, candidates, rewards). |
| `ppo.py` | Masked PPO self-play trainer (PyTorch; CUDA/MPS/CPU). |
| `export_onnx.py` | Checkpoint → ONNX + meta json. |
| `smoke.py` | Torch-free plumbing check (numpy only) — full episode through the worker. |
| `requirements.txt` | `torch`, `numpy`, `onnx`, `onnxruntime` (optional). |

## Prerequisites

```bash
# 1. Build engine-ts (the worker is dist/cardengine/ai/worker.js)
cd engine-ts && ./node_modules/.bin/tsc
# 2. Build or reuse the wasm packs (wasm-poc/wasm-packs/<game>.wasm)
cd ../wasm-poc && bash build.sh
# 3. Python deps (pick the torch wheel for your accelerator)
python3 -m pip install -r tools/train/requirements.txt
```

## Quick start

```bash
# plumbing check (no torch needed)
python3 tools/train/smoke.py --game gomoku --pack wasm-poc/wasm-packs/gomoku.wasm

# train self-play PPO on 五子棋 (GPU if available, else CPU)
python3 tools/train/ppo.py --game gomoku --pack wasm-poc/wasm-packs/gomoku.wasm \
    --updates 20 --episodes 8 --device auto --out tools/train/out/gomoku.pt

# export for server/browser inference
python3 tools/train/export_onnx.py --model tools/train/out/gomoku.pt --out tools/train/out/gomoku.onnx
```

Any game works the same way: `--game doudizhu`, `--game uno`, `--game chess`, … (add `--seats N` to
override the table size, omit `--pack` to train against the TS rules modules).

## Observation / action contract

- Observation: fixed-size `Float32Array` of length `OBS_DIM` (676 for `OBS_VERSION=1`), masked per seat —
  see `engine-ts/src/cardengine/ai/observation.ts` for the exact layout.
- Actions: the candidate list is the game's prompt DSL expanded to concrete intents (plus optional per-game
  hints); each candidate has a stable JSON `key`. The policy scores one logit per candidate (variable K,
  capped at `MAX_CANDIDATES=64` per decision).
- Rewards: `+1` winner, `-1` losers, `0` draw; terminal only.
