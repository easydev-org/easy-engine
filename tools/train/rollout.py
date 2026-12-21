"""Parallel rollout workers for engine-ts AI training.

Each `RolloutPool` owns N Node processes (`engine-ts/dist/cardengine/ai/rollout.js`) that run COMPLETE
self-play / vs-bot episodes in-process with the current policy weights (TS `PolicyNet`). Python only sends
one `rollout` request per batch of episodes and receives the samples for the PPO update, so there is no
per-step RPC and no Python re-implementation of rules/actions/observations.

    pool = RolloutPool("gomoku", pack="wasm-poc/wasm-packs/gomoku.wasm", workers=4)
    pool.sync(policy_export_path)                       # export weights, send path to every worker
    batch = pool.rollout(count=8, seed_base=..., opponents=None)
    # batch.states [n, obsBaseDim], batch.cands [n, K, candFeats], batch.counts [n], batch.actions/…
"""
from __future__ import annotations

import base64
import json
import os
import subprocess
import threading
from dataclasses import dataclass
from typing import Any

import numpy as np


@dataclass
class Batch:
    n: int
    states: np.ndarray        # float32 [n, obsBaseDim]
    cands: np.ndarray         # float32 [n, K, candFeats]  (zero-padded to K = max counts)
    counts: np.ndarray        # int32 [n]
    actions: np.ndarray       # int64 [n]
    logps: np.ndarray         # float32 [n]
    values: np.ndarray        # float32 [n]
    returns: np.ndarray       # float32 [n]
    seats: np.ndarray         # int32 [n]
    positions: np.ndarray     # int32 [n]  per-position policy id (hints.position; 0 for generic games)
    episodes: list[dict[str, Any]]
    # conv (board) policies only (None otherwise):
    boards: np.ndarray | None = None     # float32 [n, C, S, S]
    slots: np.ndarray | None = None      # int64 [n, K] board slot per candidate (-1 = none)

    def __len__(self) -> int:
        return self.n


def _decode(resp: dict[str, Any], obs_base_dim: int, cand_feats: int, board_channels: int = 4, board_size: int = 15) -> Batch:
    s = resp["samples"]
    n = int(s["n"])
    states = np.frombuffer(base64.b64decode(s["states"]), dtype="<f4").reshape(n, obs_base_dim) if n else np.zeros((0, obs_base_dim), dtype=np.float32)
    counts = np.asarray(s["counts"], dtype=np.int32)
    K = int(counts.max()) if n else 0
    cands = np.zeros((n, K, cand_feats), dtype=np.float32)
    if n:
        flat = np.frombuffer(base64.b64decode(s["cands"]), dtype="<f4")
        off = 0
        for i, k in enumerate(counts):
            cands[i, :k] = flat[off:off + k * cand_feats].reshape(k, cand_feats)
            off += k * cand_feats
    boards = None; slots = None
    if n and s.get("boards"):
        C, S = board_channels, board_size
        boards = np.frombuffer(base64.b64decode(s["boards"]), dtype="<f4").reshape(n, C, S, S).astype(np.float32, copy=True)
        slots = np.full((n, K), -1, dtype=np.int64)
        flat = list(s.get("slots") or [])
        off = 0
        for i, k in enumerate(counts):
            slots[i, :k] = flat[off:off + k]
            off += k
    return Batch(n=n, states=states.astype(np.float32, copy=True), cands=cands,
                 counts=counts, actions=np.asarray(s["actions"], dtype=np.int64),
                 logps=np.asarray(s["logps"], dtype=np.float32), values=np.asarray(s["values"], dtype=np.float32),
                 returns=np.asarray(s["returns"], dtype=np.float32), seats=np.asarray(s["seats"], dtype=np.int32),
                 positions=np.asarray(s.get("positions") or [0] * n, dtype=np.int32),
                 episodes=list(resp.get("episodes") or []), boards=boards, slots=slots)


class Worker:
    def __init__(self, game: str, *, pack: str | None = None, seats: int | None = None,
                 node: str = "node", engine_dir: str | None = None, seed: int = 1):
        here = os.path.dirname(os.path.abspath(__file__))
        engine_dir = engine_dir or os.environ.get("ENGINE_TS_DIR") or os.path.abspath(os.path.join(here, "..", "..", "engine-ts"))
        js = os.path.join(engine_dir, "dist", "cardengine", "ai", "rollout.js")
        if not os.path.exists(js):
            raise FileNotFoundError(f"rollout worker not built: {js} (run `tsc` in engine-ts)")
        cmd = [node, js, "--game", game, "--seed", str(seed)]
        if pack:
            cmd += ["--pack", pack]
        if seats:
            cmd += ["--seats", str(seats)]
        self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     text=True, bufsize=1)
        self._lock = threading.Lock()
        self.info = self._call({"op": "info"})
        self.obs_base_dim = int(self.info["obsBaseDim"])
        self.cand_feats = int(self.info["candFeats"])
        self.board_size = int(self.info["boardSize"])
        self.board_channels = int(self.info["boardChannels"])
        self.max_cand = int(self.info["maxCand"])
        self.seats = int(seats or self.info["minSeats"])

    def _call(self, req: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            assert self.proc.stdin and self.proc.stdout
            self.proc.stdin.write(json.dumps(req) + "\n")
            self.proc.stdin.flush()
            line = self.proc.stdout.readline()
            if not line:
                err = self.proc.stderr.read() if self.proc.stderr else ""
                raise RuntimeError(f"rollout worker exited: {err.strip()}")
            resp = json.loads(line)
            if "error" in resp:
                raise RuntimeError(f"rollout worker error: {resp['error']}")
            return resp

    def sync(self, path: str) -> dict[str, Any]:
        return self._call({"op": "sync", "path": path})

    def rollout(self, count: int, seed_base: int, max_steps: int, opponents: list[str] | None, greedy: bool = False, epsilon: float = 0.0) -> Batch:
        req: dict[str, Any] = {"op": "rollout", "count": int(count), "seedBase": int(seed_base) & 0xFFFFFFFF,
                               "maxSteps": int(max_steps), "seats": self.seats, "greedy": bool(greedy), "epsilon": float(epsilon)}
        if opponents:
            req["opponents"] = opponents
        return _decode(self._call(req), self.obs_base_dim, self.cand_feats, self.board_channels, self.board_size)

    def eval(self, count: int, opponent: str, seed_base: int, max_steps: int) -> dict[str, Any]:
        return self._call({"op": "eval", "count": int(count), "opponent": opponent, "seedBase": int(seed_base) & 0xFFFFFFFF,
                           "maxSteps": int(max_steps), "seats": self.seats})

    def close(self) -> None:
        try:
            self._call({"op": "quit"})
        except Exception:
            pass
        try:
            self.proc.wait(timeout=2)
        except Exception:
            self.proc.kill()


class RolloutPool:
    """N Node rollout workers. `rollout` splits the batch across workers and concatenates the samples."""

    def __init__(self, game: str, *, pack: str | None = None, seats: int | None = None, workers: int = 1,
                 node: str = "node", engine_dir: str | None = None):
        self.game = game
        self.workers = [Worker(game, pack=pack, seats=seats, node=node, engine_dir=engine_dir, seed=i + 1) for i in range(max(1, workers))]
        w0 = self.workers[0]
        self.info = w0.info
        self.obs_base_dim = w0.obs_base_dim
        self.cand_feats = w0.cand_feats
        self.seats = w0.seats
        self.board_size = w0.board_size
        self.board_channels = w0.board_channels

    def sync(self, path: str) -> None:
        for w in self.workers:
            w.sync(path)

    def rollout(self, count: int, seed_base: int, max_steps: int, opponents: list[str] | None = None, greedy: bool = False, epsilon: float = 0.0) -> Batch:
        nw = len(self.workers)
        counts = [count // nw + (1 if i < count % nw else 0) for i in range(nw)]
        results: list[Batch | None] = [None] * nw
        errors: list[BaseException] = []

        def work(i: int) -> None:
            try:
                if counts[i] > 0:
                    results[i] = self.workers[i].rollout(counts[i], seed_base + i * 100003, max_steps, opponents, greedy, epsilon)
            except BaseException as e:  # noqa: BLE001
                errors.append(e)

        threads = [threading.Thread(target=work, args=(i,)) for i in range(nw)]
        for t in threads: t.start()
        for t in threads: t.join()
        if errors:
            raise errors[0]
        parts = [r for r in results if r is not None and r.n > 0]
        if not parts:
            return Batch(0, np.zeros((0, self.obs_base_dim), np.float32), np.zeros((0, 0, self.cand_feats), np.float32),
                         np.zeros(0, np.int32), np.zeros(0, np.int64), np.zeros(0, np.float32), np.zeros(0, np.float32),
                         np.zeros(0, np.float32), np.zeros(0, np.int32), np.zeros(0, np.int32), [])
        K = max(p.cands.shape[1] for p in parts)
        states = np.concatenate([p.states for p in parts], axis=0)
        cands = np.zeros((sum(p.n for p in parts), K, self.cand_feats), dtype=np.float32)
        off = 0
        for p in parts:
            cands[off:off + p.n, :p.cands.shape[1]] = p.cands
            off += p.n
        boards = np.concatenate([p.boards for p in parts], axis=0) if parts[0].boards is not None else None
        slots = None
        if parts[0].slots is not None:
            slots = np.full((sum(p.n for p in parts), K), -1, dtype=np.int64)
            off = 0
            for p in parts:
                slots[off:off + p.n, :p.slots.shape[1]] = p.slots
                off += p.n
        return Batch(
            n=sum(p.n for p in parts), states=states, cands=cands,
            counts=np.concatenate([p.counts for p in parts]),
            actions=np.concatenate([p.actions for p in parts]),
            logps=np.concatenate([p.logps for p in parts]),
            values=np.concatenate([p.values for p in parts]),
            returns=np.concatenate([p.returns for p in parts]),
            seats=np.concatenate([p.seats for p in parts]),
            positions=np.concatenate([p.positions for p in parts]),
            episodes=[e for p in parts for e in p.episodes],
            boards=boards, slots=slots,
        )

    def eval(self, count: int, opponent: str, seed_base: int, max_steps: int) -> dict[str, Any]:
        # evaluation is sequential on worker 0 (fast enough; keeps deterministic seeds)
        return self.workers[0].eval(count, opponent, seed_base, max_steps)

    def close(self) -> None:
        for w in self.workers:
            w.close()

    def __enter__(self) -> "RolloutPool":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()
