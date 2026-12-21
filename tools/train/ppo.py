"""Masked PPO self-play trainer for engine-ts games (device-agnostic: CUDA / MPS / CPU).

Training loop:
  1. `RolloutPool` (N Node processes, same `.wasm` packs as the server) runs complete episodes with the
     current policy weights — in-process TS inference, no per-step RPC.
  2. Python collects `(state, cand, mask, board, patches, action, logp, value, return)` batches and does
     minibatch PPO updates on the selected device (`--device auto` = cuda → mps → cpu).
  3. The updated weights are exported to the compact `.policy` binary and synced to every worker.
  4. Optional greedy evaluation against built-in bots (random / heuristic / search).

Network: `tools/train/model.py` (MLP + candidate encoder; small 3×3 conv trunk for grid boards).

    python3 tools/train/ppo.py --game gomoku --pack wasm-poc/wasm-packs/gomoku.wasm \
        --workers 4 --updates 100 --episodes 16 --eval-every 10 --out tools/train/out/gomoku.pt
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import time
from dataclasses import dataclass
from typing import Any

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from export_policy import export as export_policy  # noqa: E402
from model import build_model, build_multi, param_count  # noqa: E402
from rollout import Batch, RolloutPool  # noqa: E402

BOARD_CHANNELS, BOARD_SIZE = 4, 15


def pick_device(name: str) -> str:
    if name != "auto":
        return name
    import torch
    if torch.cuda.is_available():
        return "cuda"
    if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def batch_tensors(batch: Batch, device: str):
    """Board planes + candidate slots as torch tensors (or None for non-board games)."""
    import torch
    board = torch.from_numpy(batch.boards).to(device) if batch.boards is not None else None
    slots = torch.from_numpy(batch.slots).to(device) if batch.slots is not None else None
    return board, slots


def _concat_batches(parts, obs_base_dim: int, cand_feats: int) -> Batch:
    """Concatenate per-episode Batch objects (different K / board sizes)."""
    parts = [p for p in parts if p is not None and p.n > 0]
    if not parts:
        return Batch(0, np.zeros((0, obs_base_dim), np.float32), np.zeros((0, 0, cand_feats), np.float32),
                     np.zeros(0, np.int32), np.zeros(0, np.int64), np.zeros(0, np.float32), np.zeros(0, np.float32),
                     np.zeros(0, np.float32), np.zeros(0, np.int32), np.zeros(0, np.int32), [])
    K = max(p.cands.shape[1] for p in parts)
    n = sum(p.n for p in parts)
    states = np.concatenate([p.states for p in parts], axis=0)
    cands = np.zeros((n, K, cand_feats), dtype=np.float32)
    off = 0
    for p in parts:
        cands[off:off + p.n, :p.cands.shape[1]] = p.cands
        off += p.n
    boards = np.concatenate([p.boards for p in parts], axis=0) if parts[0].boards is not None else None
    slots = None
    if parts[0].slots is not None:
        slots = np.full((n, K), -1, dtype=np.int64)
        off = 0
        for p in parts:
            slots[off:off + p.n, :p.slots.shape[1]] = p.slots
            off += p.n
    return Batch(n=n, states=states, cands=cands,
                 counts=np.concatenate([p.counts for p in parts]),
                 actions=np.concatenate([p.actions for p in parts]),
                 logps=np.concatenate([p.logps for p in parts]),
                 values=np.concatenate([p.values for p in parts]),
                 returns=np.concatenate([p.returns for p in parts]),
                 seats=np.concatenate([p.seats for p in parts]),
                 positions=np.concatenate([p.positions for p in parts]),
                 episodes=[e for p in parts for e in p.episodes],
                 boards=boards, slots=slots)


def ppo_update(model, optimizer, batch: Batch, device: str, *, clip: float = 0.2, epochs: int = 4,
               minibatch: int = 128, value_coef: float = 0.5, ent_coef: float = 0.01, board: Any = None,
               slots: Any = None) -> dict[str, float]:
    import torch
    import torch.nn.functional as F
    n = batch.n
    states = torch.from_numpy(batch.states).to(device)
    K = batch.cands.shape[1]
    cand = torch.from_numpy(batch.cands).to(device)
    mask = torch.arange(K, device=device).unsqueeze(0) < torch.from_numpy(batch.counts).to(device).unsqueeze(1)
    actions = torch.from_numpy(batch.actions).to(device)
    old_logp = torch.from_numpy(batch.logps).to(device)
    old_val = torch.from_numpy(batch.values).to(device)
    ret = torch.from_numpy(batch.returns).to(device)
    adv = ret - old_val
    if n > 1:
        adv = (adv - adv.mean()) / (adv.std() + 1e-6)
    stats = {"pg": 0.0, "v": 0.0, "ent": 0.0, "kl": 0.0}
    for _ in range(epochs):
        perm = torch.randperm(n, device=device)
        for start in range(0, n, minibatch):
            mb = perm[start:start + minibatch]
            b = board[mb] if board is not None else None
            sl = slots[mb] if slots is not None else None
            pos = torch.from_numpy(batch.positions).to(device)[mb]
            logits, value = model(states[mb], cand[mb], mask[mb], b, sl, pos)
            dist = torch.distributions.Categorical(logits=logits)
            new_logp = dist.log_prob(actions[mb])
            ratio = (new_logp - old_logp[mb]).exp()
            a = adv[mb]
            pg_loss = torch.max(-a * ratio, -a * ratio.clamp(1 - clip, 1 + clip)).mean()
            v_loss = F.mse_loss(value, ret[mb])
            ent = dist.entropy().mean()
            loss = pg_loss + value_coef * v_loss - ent_coef * ent
            optimizer.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 0.5)
            optimizer.step()
            stats["pg"] += float(pg_loss.item())
            stats["v"] += float(v_loss.item())
            stats["ent"] += float(ent.item())
            stats["kl"] += float((old_logp[mb] - new_logp).mean().item())
    k = max(1, epochs * ((n + minibatch - 1) // minibatch))
    return {k2: v / k for k2, v in stats.items()}


def main() -> None:
    ap = argparse.ArgumentParser(description="Masked PPO self-play trainer for engine-ts games (parallel Node rollouts)")
    ap.add_argument("--game", required=True)
    ap.add_argument("--pack", default=None, help="path to <game>.wasm (omit to train against the TS rules module)")
    ap.add_argument("--seats", type=int, default=None)
    ap.add_argument("--workers", type=int, default=4, help="parallel Node rollout processes")
    ap.add_argument("--device", default="auto", help="auto | cpu | cuda | mps")
    ap.add_argument("--hidden", type=int, default=256)
    ap.add_argument("--trunk", default=None, help="comma-separated hidden sizes, e.g. 512,512")
    ap.add_argument("--cand-hidden", type=int, default=64)
    ap.add_argument("--positions", type=int, default=1, help="per-position networks (e.g. 2 for 斗地主 landlord/farmer)")
    ap.add_argument("--conv", default=None, help="comma-separated conv channels for board games, e.g. 32,32")
    ap.add_argument("--updates", type=int, default=10)
    ap.add_argument("--episodes", type=int, default=8, help="episodes per update (split across workers)")
    ap.add_argument("--max-steps", type=int, default=800)
    ap.add_argument("--lr", type=float, default=3e-4)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--out", default=None, help="checkpoint path (.pt)")
    ap.add_argument("--opponent", default="", help="comma-separated per-seat bot or 'self' (e.g. 'self,random,random')")
    ap.add_argument("--opponent-pool", default="", help="comma-separated opponent bots mixed in per episode (e.g. 'random,heuristic'); empty = pure self-play")
    ap.add_argument("--opponent-pool-prob", type=float, default=0.5, help="per-seat probability a pool bot controls a seat")
    ap.add_argument("--ent-coef", type=float, default=0.003)
    ap.add_argument("--epochs", type=int, default=6)
    ap.add_argument("--minibatch", type=int, default=128)
    ap.add_argument("--eval-every", type=int, default=0)
    ap.add_argument("--eval-games", type=int, default=20)
    ap.add_argument("--eval-opponents", default="random,heuristic")
    ap.add_argument("--resume", default=None, help="checkpoint to start from")
    args = ap.parse_args()

    import torch
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    torch.set_num_threads(max(1, min(4, (os.cpu_count() or 2) // 2)))
    device = pick_device(args.device)

    pool = RolloutPool(args.game, pack=args.pack, seats=args.seats, workers=args.workers)
    info = pool.info
    seats = pool.seats
    conv = [int(x) for x in args.conv.split(",")] if args.conv else None
    trunk = [int(x) for x in args.trunk.split(",")] if args.trunk else None
    mode = "conv" if conv else "mlp"
    meta = {"game": args.game, "obsVersion": int(info["obsVersion"]), "obsDim": int(info["obsDim"]),
            "obsBaseDim": pool.obs_base_dim, "candFeats": pool.cand_feats, "hidden": args.hidden,
            "candHidden": args.cand_hidden, "seats": seats, "boardSize": pool.board_size,
            "boardChannels": pool.board_channels, "mode": mode, "conv": conv, "positions": args.positions}
    if args.positions > 1:
        model = build_multi(meta, args.positions, hidden=args.hidden, cand_hidden=args.cand_hidden, conv=conv).to(device)
    else:
        model = build_model(meta, hidden=args.hidden, trunk=trunk, cand_hidden=args.cand_hidden, conv=conv).to(device)
    optimizer = torch.optim.Adam(model.parameters(), lr=args.lr)
    if args.resume:
        ck = torch.load(args.resume, map_location="cpu", weights_only=False)
        model.load_state_dict(ck["state_dict"])
    print(f"game={args.game} seats={seats} obsBaseDim={pool.obs_base_dim} candFeats={pool.cand_feats} "
          f"params={param_count(model):,} device={device} workers={args.workers}", flush=True)

    tmp_dir = tempfile.mkdtemp(prefix="eepolicy-")
    policy_path = os.path.join(tmp_dir, "policy.bin")
    pool.sync(export_policy_path(model, meta, args.out, policy_path))

    fixed_bots = None
    if args.opponent:
        parts = args.opponent.split(",")
        fixed_bots = [parts[i] if i < len(parts) and parts[i] else "self" for i in range(seats)]
    pool_bots = [b for b in args.opponent_pool.split(",") if b]
    pool_p = args.opponent_pool_prob
    rng = np.random.default_rng(args.seed)
    t0 = time.time()
    for u in range(args.updates):
        if fixed_bots is not None:
            opps = fixed_bots
            batch = pool.rollout(count=args.episodes, seed_base=args.seed * 1000003 + u * 10007 + 1,
                                 max_steps=args.max_steps, opponents=opps)
        elif pool_bots:
            # mixed opponent pool: every episode draws per-seat opponents (a bot from the pool, or self)
            eps = []
            for e in range(args.episodes):
                opps = ["self"] * seats
                for s in range(seats):
                    if rng.random() < pool_p:
                        opps[s] = pool_bots[int(rng.integers(0, len(pool_bots)))]
                if all(o == "self" for o in opps):
                    opps[int(rng.integers(0, seats))] = pool_bots[int(rng.integers(0, len(pool_bots)))]
                eps.append(opps)
            # run episodes individually (each has its own opponent assignment)
            parts = []
            for e, opps in enumerate(eps):
                parts.append(pool.rollout(count=1, seed_base=args.seed * 1000003 + u * 10007 + e * 7919 + 1,
                                          max_steps=args.max_steps, opponents=opps))
            batch = _concat_batches(parts, pool.obs_base_dim, pool.cand_feats)
        else:
            batch = pool.rollout(count=args.episodes, seed_base=args.seed * 1000003 + u * 10007 + 1,
                                 max_steps=args.max_steps, opponents=None)
        done_n = sum(1 for e in batch.episodes if e["done"])
        if batch.n == 0:
            print(f"[{u:03d}] no samples"); continue
        board, slots = batch_tensors(batch, device)
        stats = ppo_update(model, optimizer, batch, device, board=board, slots=slots, ent_coef=args.ent_coef, epochs=args.epochs, minibatch=args.minibatch)
        msg = (f"[{u:03d}] samples={batch.n} done={done_n}/{args.episodes} "
               f"pg={stats['pg']:.3f} v={stats['v']:.3f} ent={stats['ent']:.3f} kl={stats['kl']:.4f} ({time.time() - t0:.1f}s)")
        if args.eval_every and (u + 1) % args.eval_every == 0:
            pool.sync(export_policy_path(model, meta, args.out, policy_path))
            for opp in [o for o in args.eval_opponents.split(",") if o]:
                ev = pool.eval(args.eval_games, opp, 90000 + u * 7919, args.max_steps)
                msg += f" | vs {opp}: {ev['winRate']:.2f} ({ev['wins']}W/{ev['draws']}D/{ev['losses']}L)"
        print(msg, flush=True)
        if args.out and (u + 1) % max(1, args.eval_every or 1) == 0:
            save_checkpoint(model, meta, args.out)
    if args.out:
        save_checkpoint(model, meta, args.out)
        print(f"saved {args.out}")
    pool.close()


def save_checkpoint(model, meta: dict, path: str) -> None:
    import torch
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    torch.save({"state_dict": model.state_dict(), "meta": meta}, path)


def export_policy_path(model, meta: dict, ckpt_path: str | None, out_path: str) -> str:
    """Save a temp checkpoint + export the `.policy` binary for the rollout workers."""
    import torch
    tmp_ckpt = out_path + ".pt"
    torch.save({"state_dict": model.state_dict(), "meta": meta}, tmp_ckpt)
    export_policy(tmp_ckpt, out_path)
    return out_path


if __name__ == "__main__":
    main()
