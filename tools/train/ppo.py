"""Masked PPO self-play trainer (device-agnostic: CUDA / MPS / CPU).

Architecture:
  CPU workers (Node + .wasm packs via EngineEnv)  ──obs / candidate mask──▶ rollout buffer
            ▲                                                                      │
            └──────── policy weights (synced after every update) ◀── GPU learner (PyTorch)

Every seat shares ONE policy (self-play). Actions are a variable-length candidate list per decision; the
policy outputs one logit per candidate, so the mask is trivially "all candidates". A candidate list is
encoded as the policy input `obs` concatenated with the candidate-index one-hot / embedding, i.e. a
pointer-style scorer: score(obs, candidate_i) = MLP([obs, emb(i)]). The observation is game-generic
(see observation.ts, OBS_VERSION=1).

Usage:
  python3 tools/train/ppo.py --game gomoku --pack wasm-poc/wasm-packs/gomoku.wasm \
      --updates 50 --episodes 8 --device auto --out tools/train/out/gomoku.pt
  # then export ONNX for server / browser (onnxruntime-web WebGPU):
  python3 tools/train/export_onnx.py --model tools/train/out/gomoku.pt --out tools/train/out/gomoku.onnx

This file only needs torch + numpy; the environment runs on CPU in Node. `--device auto` picks cuda > mps > cpu.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from dataclasses import dataclass, field
from typing import Any

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from env import EngineEnv  # noqa: E402

MAX_CANDIDATES = 64  # cap per decision (hint lists can be long; keep the top MAX by prompt order)


def pick_device(name: str) -> str:
    if name != "auto":
        return name
    import torch
    if torch.cuda.is_available():
        return "cuda"
    if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


@dataclass
class Sample:
    obs: np.ndarray                 # float32[obs_dim]
    seat: int
    n_cand: int
    action: int
    logp: float
    value: float
    ret: float = 0.0                # terminal return for the acting seat (+1 / -1 / 0)


def build_model(obs_dim: int, hidden: int, max_cand: int):
    import torch
    import torch.nn as nn

    class Policy(nn.Module):
        """score(obs, candidate slot i) = head([trunk(obs), emb(i)]) -> logit; critic(obs) -> value."""
        def __init__(self) -> None:
            super().__init__()
            self.trunk = nn.Sequential(nn.Linear(obs_dim, hidden), nn.Tanh(), nn.Linear(hidden, hidden), nn.Tanh())
            self.cand = nn.Embedding(max_cand, hidden)
            self.head = nn.Sequential(nn.Linear(hidden * 2, hidden), nn.Tanh(), nn.Linear(hidden, 1))
            self.critic = nn.Sequential(nn.Linear(hidden, hidden), nn.Tanh(), nn.Linear(hidden, 1))

        def forward(self, obs, cand_idx):
            h = self.trunk(obs)                                   # [B, H]
            e = self.cand(cand_idx)                               # [B, K, H]
            x = torch.cat([h.unsqueeze(1).expand(-1, e.shape[1], -1), e], dim=-1)
            logits = self.head(x).squeeze(-1)                     # [B, K]
            value = self.critic(h).squeeze(-1)                    # [B]
            return logits, value

    return Policy()


def collect_episode(env: EngineEnv, policy, device: str, seed: int, bots: list[str] | None,
                    max_steps: int = 600) -> tuple[list[Sample], dict[str, Any]]:
    """Run one self-play episode. Seats listed in `bots` are controlled by the heuristic/random bot
    (opponent pool), the rest by the current policy."""
    import torch
    s = env.reset(seed=seed)
    samples: list[Sample] = []
    seat_samples: dict[int, list[Sample]] = {}
    n = 0
    while not s.done and s.actor is not None and n < max_steps:
        seat = s.actor
        cands = s.candidates[:MAX_CANDIDATES]
        if bots and bots[seat] != "self":
            s2 = env.step_bot(seat, bots[seat], seed=seed * 31 + n)
            if s2.ok:  # bot action accepted; otherwise fall through to the policy
                s = s2
                n += 1
                continue
        if not cands:
            break
        K = len(cands)
        with torch.no_grad():
            obs_t = torch.from_numpy(s.obs).to(device).unsqueeze(0)
            idx_t = torch.arange(K, device=device).unsqueeze(0)
            logits, value = policy(obs_t, idx_t)
            dist = torch.distributions.Categorical(logits=logits[0])
            action = int(dist.sample().item())
            logp = float(dist.log_prob(torch.tensor(action, device=device)).item())
            v = float(value[0].item())
        ns = env.step(seat, action)
        if not ns.ok:
            # rejected action (should be rare: candidates come from the rules prompt) — try the next candidate
            alt = (action + 1) % K
            ns = env.step(seat, alt)
            action = alt
            if not ns.ok:
                s = ns
                n += 1
                continue
        smp = Sample(obs=s.obs.copy(), seat=seat, n_cand=K, action=action, logp=logp, value=v)
        samples.append(smp)
        seat_samples.setdefault(seat, []).append(smp)
        s = ns
        n += 1
    # terminal-only rewards: every decision of seat s gets seat s's terminal reward as its return
    returns = s.rewards
    for seat, lst in seat_samples.items():
        r = float(returns[seat]) if seat < len(returns) else 0.0
        for smp in lst:
            smp.ret = r
    return samples, {"done": s.done, "steps": n, "rewards": returns}


def ppo_update(policy, optimizer, batch: list[Sample], returns: list[float], device: str,
               clip: float = 0.2, epochs: int = 4, minibatch: int = 64) -> dict[str, float]:
    import torch
    import torch.nn.functional as F
    obs = torch.from_numpy(np.stack([b.obs for b in batch])).to(device)
    seats = torch.tensor([b.seat for b in batch], device=device)
    K = max(b.n_cand for b in batch)
    cand_idx = torch.arange(K, device=device).unsqueeze(0).expand(len(batch), -1)
    # per-sample mask: only the first n_cand candidates are valid
    valid = torch.arange(K, device=device).unsqueeze(0) < torch.tensor([b.n_cand for b in batch], device=device).unsqueeze(1)
    actions = torch.tensor([b.action for b in batch], device=device)
    old_logp = torch.tensor([b.logp for b in batch], dtype=torch.float32, device=device)
    old_val = torch.tensor([b.value for b in batch], dtype=torch.float32, device=device)
    ret = torch.tensor(returns, dtype=torch.float32, device=device)
    adv = ret - old_val
    if adv.numel() > 1:
        adv = (adv - adv.mean()) / (adv.std() + 1e-6)
    stats = {"pg": 0.0, "v": 0.0, "ent": 0.0}
    N = len(batch)
    for _ in range(epochs):
        perm = torch.randperm(N, device=device)
        for start in range(0, N, minibatch):
            mb = perm[start:start + minibatch]
            logits, value = policy(obs[mb], cand_idx[mb])
            logits = logits.masked_fill(~valid[mb], -1e9)
            dist = torch.distributions.Categorical(logits=logits)
            new_logp = dist.log_prob(actions[mb])
            ratio = (new_logp - old_logp[mb]).exp()
            a = adv[mb]
            pg1 = -a * ratio
            pg2 = -a * ratio.clamp(1 - clip, 1 + clip)
            pg_loss = torch.max(pg1, pg2).mean()
            v_loss = F.mse_loss(value, ret[mb])
            ent = dist.entropy().mean()
            loss = pg_loss + 0.5 * v_loss - 0.01 * ent
            optimizer.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(policy.parameters(), 0.5)
            optimizer.step()
            stats["pg"] += float(pg_loss.item())
            stats["v"] += float(v_loss.item())
            stats["ent"] += float(ent.item())
    k = max(1, epochs * ((N + minibatch - 1) // minibatch))
    return {k2: v / k for k2, v in stats.items()}


def main() -> None:
    ap = argparse.ArgumentParser(description="Masked PPO self-play trainer for engine-ts games")
    ap.add_argument("--game", required=True)
    ap.add_argument("--pack", default=None, help="path to <game>.wasm (omit to train against the TS rules module)")
    ap.add_argument("--seats", type=int, default=None)
    ap.add_argument("--device", default="auto", help="auto | cpu | cuda | mps")
    ap.add_argument("--hidden", type=int, default=128)
    ap.add_argument("--updates", type=int, default=10)
    ap.add_argument("--episodes", type=int, default=8, help="episodes per update")
    ap.add_argument("--lr", type=float, default=3e-4)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--out", default=None, help="checkpoint path (.pt)")
    ap.add_argument("--opponent", default="", help="comma-separated seats controlled by a bot (e.g. 'random' for seat 0)")
    args = ap.parse_args()

    import torch
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    device = pick_device(args.device)

    with EngineEnv(args.game, pack=args.pack, seats=args.seats, seed=args.seed) as env:
        seats = args.seats or int(env.info["minSeats"])
        obs_dim = env.obs_dim
        policy = build_model(obs_dim, args.hidden, MAX_CANDIDATES).to(device)
        optimizer = torch.optim.Adam(policy.parameters(), lr=args.lr)
        bots = None
        if args.opponent:
            parts = args.opponent.split(",")
            bots = [parts[i] if i < len(parts) and parts[i] else "self" for i in range(seats)]
        meta = {"game": args.game, "obsVersion": env.obs_version, "obsDim": obs_dim, "hidden": args.hidden,
                "maxCandidates": MAX_CANDIDATES, "seats": seats}
        t0 = time.time()
        for u in range(args.updates):
            batch: list[Sample] = []
            rets: list[float] = []
            wins = 0
            done_n = 0
            for e in range(args.episodes):
                samples, info = collect_episode(env, policy, device, seed=args.seed + u * 1000 + e, bots=bots)
                if not samples:
                    continue
                # seat-perspective return: terminal reward for the acting seat
                r = info["rewards"]
                for smp in samples:
                    batch.append(smp)
                    rets.append(smp.ret)
                done_n += 1 if info["done"] else 0
                if any(x > 0 for x in r):
                    wins += 1
            if not batch:
                print(f"[{u}] no samples (game may be stuck at opening)"); continue
            stats = ppo_update(policy, optimizer, batch, rets, device)
            print(f"[{u:03d}] device={device} samples={len(batch)} done={done_n}/{args.episodes} "
                  f"pg={stats['pg']:.3f} v={stats['v']:.3f} ent={stats['ent']:.3f} "
                  f"({time.time() - t0:.1f}s)")
        if args.out:
            os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
            torch.save({"state_dict": policy.state_dict(), "meta": meta}, args.out)
            print(f"saved {args.out}")


if __name__ == "__main__":
    main()
