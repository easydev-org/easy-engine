"""DMC (Deep Monte-Carlo) self-play trainer for engine-ts games — DouZero-style, with a replay buffer.

Why DMC: for games with huge variable action sets and long episodes (斗地主 ~90 decisions/episode) on-policy
PPO is high-variance and unstable. DMC is simpler and more sample-efficient:

  actors (ε-greedy, no grad) ──(state, cand, action, return)──▶ replay buffer (N steps) ──▶ learner
        ▲                                                                                     │
        └──────────────────────── weights synced every update (same .policy format) ◀─────────┘
  loss = MSE( Q(state, cand)[action], return_of_acting_seat ) + 0.1 * MSE(value(state), return)

Stabilisers (what makes it converge):
  · replay buffer: every update samples random minibatches from the last N transitions (not just the fresh
    batch), so the gradient is low-variance and old states are revisited;
  · lower learning rate (5e-5..1e-4) + gradient clipping;
  · opponent pool: other seats are self-play with prob (1-p), otherwise a built-in bot (random/heuristic);
  · evaluation every K updates on fixed seeds; best checkpoint (by eval score) is kept.
Everything generic: same Node rollout workers, same observation v5, same `model.py` network (mlp/conv),
same `.policy` export.
"""
from __future__ import annotations

import argparse
import os
import sys
import tempfile
import time
from collections import deque

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from export_policy import export as export_policy  # noqa: E402
from model import build_model, build_multi, param_count  # noqa: E402
from ppo import pick_device  # noqa: E402
from rollout import Batch, RolloutPool  # noqa: E402


class Replay:
    """Fixed-capacity transition buffer: (state, cand[K], action, return, seat)."""
    def __init__(self, cap: int, state_dim: int, cand_feats: int):
        self.cap = cap; self.state_dim = state_dim; self.cand_feats = cand_feats
        self.states = np.zeros((cap, state_dim), dtype=np.float32)
        self.cands = np.zeros((cap, 225, cand_feats), dtype=np.float32)  # Kmax padded per-sample
        self.counts = np.zeros(cap, dtype=np.int32)
        self.actions = np.zeros(cap, dtype=np.int64)
        self.returns = np.zeros(cap, dtype=np.float32)
        self.seats = np.zeros(cap, dtype=np.int32)
        self.positions = np.zeros(cap, dtype=np.int32)
        self.n = 0; self.ptr = 0

    def add_batch(self, b: Batch) -> None:
        if b.n == 0:
            return
        K = b.cands.shape[1]
        for i in range(b.n):
            j = self.ptr
            self.states[j] = b.states[i]
            k = int(b.counts[i])
            self.cands[j, :k] = b.cands[i, :k]
            self.counts[j] = k
            self.actions[j] = b.actions[i]
            self.returns[j] = b.returns[i]
            self.seats[j] = b.seats[i]
            self.positions[j] = b.positions[i] if hasattr(b, "positions") else 0
            self.ptr = (self.ptr + 1) % self.cap
            self.n = min(self.cap, self.n + 1)
        void = K; del void

    def sample(self, rng: np.random.Generator, n: int):
        idx = rng.integers(0, self.n, size=n)
        return self.states[idx], self.cands[idx], self.counts[idx], self.actions[idx], self.returns[idx], self.positions[idx]


def dmc_update(model, optimizer, replay: Replay, rng, device: str, *, steps: int = 8, minibatch: int = 256,
               value_coef: float = 0.1) -> dict[str, float]:
    import torch
    import torch.nn.functional as F
    total = 0.0
    for _ in range(steps):
        s, c, cnt, act, ret, pos_np = replay.sample(rng, minibatch)
        K = int(cnt.max())
        s_t = torch.from_numpy(s).to(device)
        c_t = torch.from_numpy(c[:, :K]).to(device)
        mask = torch.arange(K, device=device).unsqueeze(0) < torch.from_numpy(cnt).to(device).unsqueeze(1)
        a_t = torch.from_numpy(act).to(device)
        r_t = torch.from_numpy(ret).to(device)
        pos = torch.from_numpy(pos_np).to(device)
        logits, value = model(s_t, c_t, mask, None, None, pos)
        q = logits.gather(1, a_t.unsqueeze(1)).squeeze(1)
        loss_q = F.mse_loss(q, r_t)
        loss_v = F.mse_loss(value, r_t)
        loss = loss_q + value_coef * loss_v
        optimizer.zero_grad()
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()
        total += float(loss_q.item())
    return {"loss_q": total / steps}


def main() -> None:
    ap = argparse.ArgumentParser(description="DMC (Deep Monte-Carlo) self-play trainer with replay buffer")
    ap.add_argument("--game", required=True)
    ap.add_argument("--pack", default=None)
    ap.add_argument("--seats", type=int, default=None)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--device", default="auto")
    ap.add_argument("--hidden", type=int, default=256)
    ap.add_argument("--trunk", default=None)
    ap.add_argument("--cand-hidden", type=int, default=128)
    ap.add_argument("--positions", type=int, default=1, help="per-position networks (e.g. 2 for 斗地主 landlord/farmer)")
    ap.add_argument("--conv", default=None)
    ap.add_argument("--batch-episodes", type=int, default=24, help="episodes collected per update")
    ap.add_argument("--updates", type=int, default=300)
    ap.add_argument("--max-steps", type=int, default=400)
    ap.add_argument("--lr", type=float, default=5e-5)
    ap.add_argument("--epsilon", type=float, default=0.15)
    ap.add_argument("--epsilon-final", type=float, default=0.02)
    ap.add_argument("--replay", type=int, default=120000, help="replay buffer capacity (transitions)")
    ap.add_argument("--grad-steps", type=int, default=8, help="gradient steps per update (on replay samples)")
    ap.add_argument("--minibatch", type=int, default=256)
    ap.add_argument("--opponent-pool", default="", help="comma-separated bots mixed in for some episodes")
    ap.add_argument("--opponent-pool-prob", type=float, default=0.5)
    ap.add_argument("--resume", default=None, help="checkpoint (.pt) to start from")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--eval-every", type=int, default=20)
    ap.add_argument("--eval-games", type=int, default=40)
    ap.add_argument("--eval-opponents", default="random,heuristic")
    ap.add_argument("--out", default=None)
    args = ap.parse_args()

    import torch
    torch.manual_seed(args.seed)
    rng = np.random.default_rng(args.seed)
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
            "boardChannels": pool.board_channels, "mode": "conv" if conv else "mlp", "conv": conv, "positions": args.positions}
    if args.positions > 1:
        model = build_multi(meta, args.positions, hidden=args.hidden, cand_hidden=args.cand_hidden, conv=conv).to(device)
    else:
        model = build_model(meta, hidden=args.hidden, trunk=trunk, cand_hidden=args.cand_hidden, conv=conv).to(device)
    if args.resume:
        ck = torch.load(args.resume, map_location="cpu", weights_only=False)
        # meta from the checkpoint wins for architecture (hidden/trunk/positions must match)
        cm = ck.get("meta", {})
        for k in ("hidden", "candHidden", "positions", "conv", "mode"):
            if k in cm:
                meta[k] = cm[k]
        if int(cm.get("positions", 1)) > 1:
            model = build_multi(meta, int(cm["positions"]), hidden=int(cm.get("hidden", args.hidden)), cand_hidden=int(cm.get("candHidden", args.cand_hidden)), conv=cm.get("conv")).to(device)
        else:
            model = build_model(meta, hidden=int(cm.get("hidden", args.hidden)), cand_hidden=int(cm.get("candHidden", args.cand_hidden)), conv=cm.get("conv")).to(device)
        model.load_state_dict(ck["state_dict"])
        print(f"resumed from {args.resume} (positions={meta.get('positions', 1)}, hidden={meta.get('hidden')})", flush=True)
    optimizer = torch.optim.Adam(model.parameters(), lr=args.lr)
    replay = Replay(args.replay, pool.obs_base_dim, pool.cand_feats)
    print(f"game={args.game} seats={seats} mode={meta['mode']} params={param_count(model):,} device={device} workers={args.workers}", flush=True)

    tmp_dir = tempfile.mkdtemp(prefix="eedmc-")
    policy_path = os.path.join(tmp_dir, "policy.bin")

    def sync():
        ckpt = policy_path + ".pt"
        torch.save({"state_dict": model.state_dict(), "meta": meta}, ckpt)
        export_policy(ckpt, policy_path)
        pool.sync(policy_path)

    def save(path: str) -> None:
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        torch.save({"state_dict": model.state_dict(), "meta": meta}, path)

    sync()
    pool_bots = [b for b in args.opponent_pool.split(",") if b]
    t0 = time.time()
    best_score = -1.0
    for u in range(args.updates):
        frac = u / max(1, args.updates - 1)
        eps = args.epsilon + (args.epsilon_final - args.epsilon) * frac
        if pool_bots:
            # each episode: with prob pool_prob the non-"self" seats are bots from the pool (otherwise self-play)
            parts = []
            for e in range(args.batch_episodes):
                opps = ["self"] * seats
                if rng.random() < args.opponent_pool_prob:
                    for s in range(seats):
                        if rng.random() < 0.5:
                            opps[s] = pool_bots[int(rng.integers(0, len(pool_bots)))]
                    if all(o == "self" for o in opps):
                        opps[int(rng.integers(0, seats))] = pool_bots[int(rng.integers(0, len(pool_bots)))]
                parts.append(pool.rollout(count=1, seed_base=args.seed * 1000003 + u * 10007 + e * 7919 + 1,
                                          max_steps=args.max_steps, opponents=opps, epsilon=eps))
            from ppo import _concat_batches
            batch = _concat_batches(parts, pool.obs_base_dim, pool.cand_feats)
        else:
            batch = pool.rollout(count=args.batch_episodes, seed_base=args.seed * 1000003 + u * 10007 + 1,
                                 max_steps=args.max_steps, opponents=None, epsilon=eps)
        replay.add_batch(batch)
        if replay.n < args.minibatch:
            continue
        st = dmc_update(model, optimizer, replay, rng, device, steps=args.grad_steps, minibatch=args.minibatch)
        msg = (f"[{u:03d}] samples={batch.n} buf={replay.n} done={sum(1 for e in batch.episodes if e['done'])}/{args.batch_episodes} "
               f"eps={eps:.2f} loss_q={st['loss_q']:.3f} ({time.time() - t0:.1f}s)")
        if args.eval_every and (u + 1) % args.eval_every == 0:
            sync()
            score = 0.0
            for opp in [o for o in args.eval_opponents.split(",") if o]:
                ev = pool.eval(args.eval_games, opp, 90000 + u * 7919, args.max_steps)
                score += ev["winRate"]
                msg += f" | vs {opp}: {ev['winRate']:.2f} ({ev['wins']}W/{ev['draws']}D/{ev['losses']}L)"
            score /= max(1, len([o for o in args.eval_opponents.split(",") if o]))
            if args.out and score > best_score:
                best_score = score; save(args.out)
                msg += f" | best={best_score:.2f} saved"
        else:
            sync()
        print(msg, flush=True)
    if args.out and not os.path.exists(args.out):
        save(args.out)
    if args.out:
        print(f"done; best eval score {best_score:.2f} -> {args.out}")
    pool.close()


if __name__ == "__main__":
    main()
