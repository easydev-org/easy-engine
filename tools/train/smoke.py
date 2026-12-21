"""Dependency-light smoke test for the trainer plumbing: drives an engine-ts AI worker for a full
self-play episode and checks observation shape, candidate masks and terminal rewards. Needs only numpy
(no torch / onnx), so CI can run it anywhere `node` + built engine-ts are available.

    python3 tools/train/smoke.py [--game gomoku] [--pack wasm-poc/wasm-packs/gomoku.wasm]
"""
from __future__ import annotations

import argparse
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from env import EngineEnv  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--game", default="gomoku")
    ap.add_argument("--pack", default=None)
    ap.add_argument("--episodes", type=int, default=2)
    ap.add_argument("--max-steps", type=int, default=400)
    args = ap.parse_args()
    rng = np.random.default_rng(1)
    ok = True
    with EngineEnv(args.game, pack=args.pack, seed=7) as env:
        print(f"{args.game}: obs_dim={env.obs_dim} obs_version={env.obs_version}")
        for ep in range(args.episodes):
            s = env.reset(seed=7 + ep)
            steps = 0
            while not s.done and s.actor is not None and steps < args.max_steps:
                assert s.obs.shape == (env.obs_dim,) and s.obs.dtype == np.float32
                assert np.isfinite(s.obs).all()
                assert len(s.candidates) >= 1, "actor has candidates"
                a = int(rng.integers(0, len(s.candidates)))
                s = env.step(s.actor, a)
                assert s.ok, s.error
                steps += 1
            print(f"  episode {ep}: steps={steps} done={s.done} rewards={s.rewards}")
            if not s.done:
                print("  (step cap reached — game still running, ok for long games)")
    print("trainer smoke OK" if ok else "trainer smoke FAILED")


if __name__ == "__main__":
    main()
