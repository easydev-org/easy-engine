"""Evaluate a trained `.policy` (or `.pt` checkpoint) against the built-in bots, using the same Node
rollout workers as training (`engine-ts` PolicyNet inference, greedy argmax).

    python3 tools/train/eval_policy.py --game gomoku --pack wasm-poc/wasm-packs/gomoku.wasm \
        --policy tools/train/out/gomoku.policy --opponents random,heuristic --games 40
    # baseline (uniform random policy) for comparison:
    python3 tools/train/eval_policy.py --game gomoku --pack wasm-poc/wasm-packs/gomoku.wasm --baseline --games 40
"""
from __future__ import annotations

import argparse
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rollout import RolloutPool  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--game", required=True)
    ap.add_argument("--pack", default=None)
    ap.add_argument("--policy", default=None, help=".policy file (or .pt checkpoint, exported on the fly)")
    ap.add_argument("--baseline", action="store_true", help="evaluate without syncing a policy (random play)")
    ap.add_argument("--opponents", default="random,heuristic")
    ap.add_argument("--games", type=int, default=40)
    ap.add_argument("--workers", type=int, default=1)
    ap.add_argument("--seats", type=int, default=None)
    ap.add_argument("--max-steps", type=int, default=800)
    args = ap.parse_args()
    if not args.baseline and not args.policy:
        ap.error("pass --policy or --baseline")

    tmpdir = tempfile.mkdtemp(prefix="eepolicy-eval-")
    policy_path = args.policy
    if policy_path and policy_path.endswith(".pt"):
        from export_policy import export
        policy_path = os.path.join(tmpdir, "policy.bin")
        export(args.policy, policy_path)
    with RolloutPool(args.game, pack=args.pack, seats=args.seats, workers=args.workers) as pool:
        if not args.baseline:
            pool.sync(policy_path)
        label = "policy" if not args.baseline else "random"
        for opp in [o for o in args.opponents.split(",") if o]:
            ev = pool.eval(args.games, opp, 90000, args.max_steps)
            per = " ".join(f"s{i}:{w}W/{d}D/{l}L" for i, (w, d, l) in enumerate(ev["perSeat"])) if pool.seats > 1 else ""
            pos = ev.get("perPos") or {}
            perpos = " ".join(f"p{k}:{v[0]}W/{v[1]}D/{v[2]}L" for k, v in sorted(pos.items())) if len(pos) > 1 else ""
            print(f"{args.game} [{label}] vs {opp:9s}: winRate={ev['winRate']:.2f} "
                  f"({ev['wins']}W/{ev['draws']}D/{ev['losses']}L, avgSteps={ev['avgSteps']:.0f})"
                  + (f" | per-seat {per}" if per else "") + (f" | per-pos {perpos}" if perpos else ""))


if __name__ == "__main__":
    main()
