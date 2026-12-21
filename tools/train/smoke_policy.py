"""End-to-end smoke: train a few PPO updates, export .policy, evaluate (needs torch)."""
import sys, os, tempfile
sys.path.insert(0, "/disks/easy-engine/tools/train")
import torch, numpy as np
from rollout import RolloutPool
from model import build_model
from ppo import export_policy_path, ppo_update, batch_tensors

def run(game, pack, conv=None, updates=2, episodes=4, workers=2, hidden=64):
    torch.set_num_threads(2)
    with RolloutPool(game, pack=pack, workers=workers) as pool:
        info = pool.info
        meta = {"game": game, "obsVersion": info["obsVersion"], "obsDim": info["obsDim"], "obsBaseDim": pool.obs_base_dim,
                "candFeats": pool.cand_feats, "hidden": hidden, "candHidden": 32, "seats": pool.seats,
                "boardSize": pool.board_size, "boardChannels": pool.board_channels, "mode": "conv" if conv else "mlp", "conv": conv}
        model = build_model(meta, conv=conv)
        path = os.path.join(tempfile.mkdtemp(prefix="ee-smoke-"), "policy.bin")
        pool.sync(export_policy_path(model, meta, None, path))
        opt = torch.optim.Adam(model.parameters(), lr=3e-4)
        for u in range(updates):
            b = pool.rollout(episodes, 1000 + u * 10007, 200, None)
            board, slots = batch_tensors(b, "cpu")
            st = ppo_update(model, opt, b, "cpu", board=board, slots=slots, epochs=2, minibatch=64)
            assert np.isfinite(st["pg"]) and np.isfinite(st["v"]), st
            pool.sync(export_policy_path(model, meta, None, path))
        ev = pool.eval(2, "random", 90000, 200)
        assert ev["games"] == 2 and ev["wins"] + ev["draws"] + ev["losses"] == 2
        print(f"smoke {game}: ok (params={sum(p.numel() for p in model.parameters()):,}, eval={ev['wins']}W/{ev['draws']}D/{ev['losses']}L)")

if __name__ == "__main__":
    run("gomoku", "/disks/easy-engine/wasm-poc/wasm-packs/gomoku.wasm", [16], updates=1, episodes=2, workers=1)
    run("doudizhu", "/disks/easy-engine/wasm-poc/wasm-packs/doudizhu.wasm", None, updates=1, episodes=2, workers=1)
