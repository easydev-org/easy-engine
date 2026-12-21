"""Quick timing benchmark: rollout throughput vs PPO update time (CPU) for a game."""
import sys, time, os
sys.path.insert(0, "/disks/easy-engine/tools/train")
import torch
from rollout import RolloutPool
from model import build_model, param_count
from ppo import export_policy_path, ppo_update, batch_tensors
torch.set_num_threads(4)

def bench(game, pack, workers, episodes, conv=None, updates=3):
    with RolloutPool(game, pack=pack, workers=workers) as pool:
        info = pool.info
        meta = {"game": game, "obsVersion": info["obsVersion"], "obsDim": info["obsDim"], "obsBaseDim": pool.obs_base_dim,
                "candFeats": pool.cand_feats, "hidden": 256, "candHidden": 64, "seats": pool.seats,
                "boardSize": pool.board_size, "boardChannels": pool.board_channels, "mode": "conv" if conv else "mlp", "conv": conv}
        model = build_model(meta, conv=conv)
        path = f"/tmp/out/bench-{game}.policy"
        pool.sync(export_policy_path(model, meta, None, path))
        opt = torch.optim.Adam(model.parameters(), lr=3e-4)
        print(f"{game}: workers={workers} episodes={episodes} params={param_count(model):,}")
        tr = tu = 0.0
        for u in range(updates):
            t0=time.time(); batch = pool.rollout(episodes, 5000 + u*10007, 500, None); t1=time.time()
            board, slots = batch_tensors(batch, "cpu")
            ppo_update(model, opt, batch, "cpu", board=board, slots=slots); t2=time.time()
            tr += t1-t0; tu += t2-t1
            pool.sync(export_policy_path(model, meta, None, path))
        print(f"  avg per update: rollout={tr/updates:.2f}s update={tu/updates:.2f}s  ({episodes/(tr/updates):.1f} eps/s)")

if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--game", default="doudizhu"); ap.add_argument("--pack", required=True)
    ap.add_argument("--workers", type=int, default=4); ap.add_argument("--episodes", type=int, default=16)
    ap.add_argument("--conv", default=None)
    a = ap.parse_args()
    bench(a.game, a.pack, a.workers, a.episodes, [int(x) for x in a.conv.split(",")] if a.conv else None)
