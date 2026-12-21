"""DMC (Deep Monte-Carlo) trainer for engine-ts games — the DouZero algorithm adapted to our generic env.

Why: for games with huge, variable action sets and long episodes (斗地主: ~90 decisions/episode, tens of
legal moves per decision), on-policy PPO has very high variance and needs thousands of episodes. DouZero's
DMC is simpler and much more sample-efficient:

  actor (ε-greedy, no grad) ──(state, cand, action, seat, return)──▶ replay buffer ──▶ learner
        ▲                                                                                │
        └──────────────────── weights synced every N episodes (same .policy format) ◀────┘
  loss = MSE( Q(state, cand)[action], return_of_seat )   (Monte-Carlo target, no critic, no GAE)

Seats are self-play; the return is the terminal reward of the acting seat (+1 / -1 / 0). Optional fixed
opponents per seat (`--opponent`) for a stronger opponent pool. Everything generic: the same rollout
workers + same observation v5 + same `model.py` network (mode mlp/conv) + same `.policy` export.
"""
from __future__ import annotations

import argparse
import os
import sys
import tempfile
import time

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from export_policy import export as export_policy  # noqa: E402
from model import build_model, param_count  # noqa: E402
from ppo import pick_device  # noqa: E402
from rollout import Batch, RolloutPool  # noqa: E402


def dmc_update(model, optimizer, batch: Batch, device: str, *, minibatch: int = 256) -> dict[str, float]:
    """One supervised pass over the collected Monte-Carlo samples: Q(s, a) -> return (MSE)."""
    import torch
    import torch.nn.functional as F
    n = batch.n
    states = torch.from_numpy(batch.states).to(device)
    K = batch.cands.shape[1]
    cand = torch.from_numpy(batch.cands).to(device)
    mask = torch.arange(K, device=device).unsqueeze(0) < torch.from_numpy(batch.counts).to(device).unsqueeze(1)
    actions = torch.from_numpy(batch.actions).to(device)
    returns = torch.from_numpy(batch.returns).to(device)
    total = 0.0; steps = 0
    for _ in range(2):  # two epochs over the fresh batch
        perm = torch.randperm(n, device=device)
        for start in range(0, n, minibatch):
            mb = perm[start:start + minibatch]
            logits, value = model(states[mb], cand[mb], mask[mb])
            q = logits.gather(1, actions[mb].unsqueeze(1)).squeeze(1)
            # critic head learns the state value too (auxiliary; target = mean return of the seat)
            loss_q = F.mse_loss(q, returns[mb])
            loss_v = F.mse_loss(value, returns[mb])
            loss = loss_q + 0.1 * loss_v
            optimizer.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
            total += float(loss_q.item()); steps += 1
    return {"loss_q": total / max(1, steps)}


def main() -> None:
    ap = argparse.ArgumentParser(description="DMC (Deep Monte-Carlo) self-play trainer for engine-ts games")
    ap.add_argument("--game", required=True)
    ap.add_argument("--pack", default=None)
    ap.add_argument("--seats", type=int, default=None)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--device", default="auto")
    ap.add_argument("--hidden", type=int, default=256)
    ap.add_argument("--trunk", default=None)
    ap.add_argument("--cand-hidden", type=int, default=128)
    ap.add_argument("--conv", default=None)
    ap.add_argument("--batch-episodes", type=int, default=24, help="episodes collected per update")
    ap.add_argument("--updates", type=int, default=200)
    ap.add_argument("--max-steps", type=int, default=400)
    ap.add_argument("--lr", type=float, default=1e-4)
    ap.add_argument("--epsilon", type=float, default=0.15, help="exploration probability during rollouts")
    ap.add_argument("--epsilon-final", type=float, default=0.02)
    ap.add_argument("--minibatch", type=int, default=256)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--opponent", default="", help="comma-separated per-seat bot or 'self'")
    ap.add_argument("--eval-every", type=int, default=20)
    ap.add_argument("--eval-games", type=int, default=40)
    ap.add_argument("--eval-opponents", default="random,heuristic")
    ap.add_argument("--out", default=None)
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
    meta = {"game": args.game, "obsVersion": int(info["obsVersion"]), "obsDim": int(info["obsDim"]),
            "obsBaseDim": pool.obs_base_dim, "candFeats": pool.cand_feats, "hidden": args.hidden,
            "candHidden": args.cand_hidden, "seats": seats, "boardSize": pool.board_size,
            "boardChannels": pool.board_channels, "mode": "conv" if conv else "mlp", "conv": conv}
    model = build_model(meta, hidden=args.hidden, trunk=trunk, cand_hidden=args.cand_hidden, conv=conv).to(device)
    optimizer = torch.optim.Adam(model.parameters(), lr=args.lr)
    print(f"game={args.game} seats={seats} mode={meta['mode']} params={param_count(model):,} device={device} workers={args.workers}", flush=True)

    tmp_dir = tempfile.mkdtemp(prefix="eedmc-")
    policy_path = os.path.join(tmp_dir, "policy.bin")

    def sync():
        ckpt = policy_path + ".pt"
        torch.save({"state_dict": model.state_dict(), "meta": meta}, ckpt)
        export_policy(ckpt, policy_path)
        pool.sync(policy_path)

    sync()
    fixed_bots = None
    if args.opponent:
        parts = args.opponent.split(",")
        fixed_bots = [parts[i] if i < len(parts) and parts[i] else "self" for i in range(seats)]
    t0 = time.time()
    eps = args.epsilon
    for u in range(args.updates):
        frac = u / max(1, args.updates - 1)
        eps = args.epsilon + (args.epsilon_final - args.epsilon) * frac
        batch = pool.rollout(count=args.batch_episodes, seed_base=args.seed * 1000003 + u * 10007 + 1,
                             max_steps=args.max_steps, opponents=fixed_bots, epsilon=eps)
        if batch.n == 0:
            print(f"[{u:03d}] no samples"); continue
        st = dmc_update(model, optimizer, batch, device, minibatch=args.minibatch)
        msg = f"[{u:03d}] samples={batch.n} done={sum(1 for e in batch.episodes if e['done'])}/{args.batch_episodes} eps={eps:.2f} loss_q={st['loss_q']:.3f} ({time.time() - t0:.1f}s)"
        if args.eval_every and (u + 1) % args.eval_every == 0:
            sync()
            for opp in [o for o in args.eval_opponents.split(",") if o]:
                ev = pool.eval(args.eval_games, opp, 90000 + u * 7919, args.max_steps)
                msg += f" | vs {opp}: {ev['winRate']:.2f} ({ev['wins']}W/{ev['draws']}D/{ev['losses']}L)"
            if args.out:
                os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
                torch.save({"state_dict": model.state_dict(), "meta": meta}, args.out)
        else:
            sync()
        print(msg, flush=True)
    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        torch.save({"state_dict": model.state_dict(), "meta": meta}, args.out)
        print(f"saved {args.out}")
    pool.close()


if __name__ == "__main__":
    main()
