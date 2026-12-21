"""Export a trained checkpoint to the compact binary `.policy` format consumed by engine-ts
(`src/cardengine/ai/policy.ts` v3 `PolicyNet.load` and the Node rollout workers).

Layout: magic b"EEPN" | u32 LE headerLen | UTF-8 JSON header {kind, version:3, meta, arch} | float32 LE weights
Weight order matches PolicyNet's loader:
  · mlp:  trunk (W,b per layer), cand (W,b), head (W,b per layer), critic (W,b per layer)
  · conv: conv layers (3×3 W,b), cell_head (1×1 W,b), state_trunk (W,b per layer), critic (W,b per layer)

    python3 tools/train/export_policy.py --model tools/train/out/gomoku.pt --out tools/train/out/gomoku.policy
"""
from __future__ import annotations

import argparse
import json
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


def _linear_parts(seq: nn.Sequential) -> list:  # type: ignore[name-defined]
    out = []
    for m in seq:
        out += [m.weight, m.bias]
    return out


def export(ckpt_path: str, out_path: str) -> dict:
    import torch
    from model import build_model

    ckpt = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    meta = ckpt["meta"]
    model = build_model(meta)
    model.load_state_dict(ckpt["state_dict"])
    model.eval()
    arch = model.arch
    parts: list[torch.Tensor] = []

    def add_linear_seq(seq) -> None:
        for m in seq.modules():
            if isinstance(m, torch.nn.Linear):
                parts.append(m.weight); parts.append(m.bias)

    if model.mode == "conv":
        for layer in model.conv.modules():
            if isinstance(layer, torch.nn.Conv2d):
                parts.append(layer.weight); parts.append(layer.bias)
        parts.append(model.cell_head.weight); parts.append(model.cell_head.bias)
        add_linear_seq(model.state_trunk)
        add_linear_seq(model.critic)
    else:
        add_linear_seq(model.trunk)
        add_linear_seq(model.cand)
        add_linear_seq(model.head)
        add_linear_seq(model.critic)

    flat = torch.cat([p.detach().cpu().float().reshape(-1) for p in parts]).contiguous()
    header = {
        "kind": "easy-engine-policy", "version": 3,
        "meta": {"game": meta["game"], "obsVersion": meta["obsVersion"], "obsBaseDim": meta["obsBaseDim"],
                 "candFeats": meta["candFeats"], "boardSize": meta.get("boardSize", 15),
                 "boardChannels": meta.get("boardChannels", 4), "hidden": meta.get("hidden", 256),
                 "seats": meta["seats"]},
        "arch": arch,
    }
    hb = json.dumps(header, separators=(",", ":")).encode("utf-8")
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(b"EEPN")
        f.write(struct.pack("<I", len(hb)))
        f.write(hb)
        f.write(flat.numpy().tobytes())
    return {"out": out_path, "params": int(flat.numel()), "bytes": os.path.getsize(out_path)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    info = export(args.model, args.out)
    print(f"exported {info['out']} ({info['params']:,} params, {info['bytes'] // 1024} KB)")


if __name__ == "__main__":
    main()
