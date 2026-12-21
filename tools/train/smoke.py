"""Torch-free plumbing check for the Node rollout workers (needs only numpy): asks a rollout worker to run
a batch of random games and checks sample shapes, candidate masks and terminal rewards. The full trainer
(PPO / conv trunk / checkpoint export) needs torch — see `tools/train/README.md`.

    python3 tools/train/smoke.py --game gomoku --pack wasm-poc/wasm-packs/gomoku.wasm
"""
from __future__ import annotations

import argparse
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rollout import RolloutPool  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--game", default="gomoku")
    ap.add_argument("--pack", default=None)
    ap.add_argument("--episodes", type=int, default=2)
    ap.add_argument("--workers", type=int, default=1)
    ap.add_argument("--max-steps", type=int, default=500)
    args = ap.parse_args()
    with RolloutPool(args.game, pack=args.pack, workers=args.workers) as pool:
        info = pool.info
        print(f"{args.game}: obs_dim={info['obsDim']} obs_version={info['obsVersion']} obs_base={pool.obs_base_dim} "
              f"cand_feats={pool.cand_feats} max_cand={info['maxCand']} workers={args.workers}")
        # random policy baseline (no weights synced -> rollout uses random legal actions)
        batch = pool.rollout(args.episodes, seed_base=7, max_steps=args.max_steps, opponents=None)
        print(f"  samples={batch.n} Kmax={batch.cands.shape[1]} states={batch.states.shape} "
              f"done={sum(1 for e in batch.episodes if e['done'])}/{len(batch.episodes)} "
              f"rewards={[e['rewards'] for e in batch.episodes][:3]}")
        assert batch.states.shape == (batch.n, pool.obs_base_dim)
        assert batch.cands.shape[0] == batch.n and batch.cands.shape[2] == pool.cand_feats
        assert np.isfinite(batch.states).all() and np.isfinite(batch.cands).all()
        assert (batch.counts >= 1).all() and (batch.counts <= batch.cands.shape[1]).all()
        assert len(batch.actions) == batch.n == len(batch.logps) == len(batch.values) == len(batch.returns)
    print("trainer smoke OK")


if __name__ == "__main__":
    main()
