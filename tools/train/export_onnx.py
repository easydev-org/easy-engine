"""Export a trained policy checkpoint to ONNX for server / browser inference (onnxruntime-node /
onnxruntime-web WebGPU). The exported graph takes (obs, candidate index slots) and returns (logits, value),
matching the `Policy.forward` used by ppo.py.

    python3 tools/train/export_onnx.py --model tools/train/out/gomoku.pt --out tools/train/out/gomoku.onnx
"""
from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ppo import MAX_CANDIDATES, build_model  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--opset", type=int, default=17)
    args = ap.parse_args()
    import torch

    ckpt = torch.load(args.model, map_location="cpu", weights_only=False)
    meta = ckpt["meta"]
    policy = build_model(int(meta["obsDim"]), int(meta["hidden"]), int(meta["maxCandidates"]))
    policy.load_state_dict(ckpt["state_dict"])
    policy.eval()
    obs = torch.zeros(1, int(meta["obsDim"]), dtype=torch.float32)
    cand = torch.arange(int(meta["maxCandidates"]), dtype=torch.long).unsqueeze(0)
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    torch.onnx.export(policy, (obs, cand), args.out, input_names=["obs", "cand_idx"], output_names=["logits", "value"],
                      dynamic_axes={"obs": {0: "batch"}, "cand_idx": {0: "batch"}, "logits": {0: "batch"}, "value": {0: "batch"}},
                      opset_version=args.opset)
    meta_path = os.path.splitext(args.out)[0] + ".meta.json"
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)
    print(f"exported {args.out} (+ {meta_path})")


if __name__ == "__main__":
    main()
