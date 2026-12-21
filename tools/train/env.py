"""EngineEnv — Python client for the engine-ts AI worker (Node subprocess, line-delimited JSON RPC).

The rules + candidate expansion + observation live in ONE place (engine-ts/src/cardengine/ai); this client
just relays reset/step/step_bot and decodes the masked observation vector. Works with the TS modules and
with the shipped .wasm packs (the worker loads them with the same wasm-registry the server uses).

    env = EngineEnv("gomoku", pack="wasm-poc/wasm-packs/gomoku.wasm", node="node", engine_dir="engine-ts")
    state = env.reset(seed=1, seats=2)
    state = env.step(seat=0, index=state.candidates.index(action_key))
"""
from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
from dataclasses import dataclass
from typing import Any, Optional

import numpy as np


@dataclass
class State:
    actor: Optional[int]          # seat that must act next, or None when done
    done: bool
    obs: np.ndarray               # float32[obs_dim] — masked view of `actor` (seat 0 when done)
    candidates: list[str]         # candidate action keys (action mask = all ones)
    rewards: list[float]          # per-seat terminal reward (+1 winner, -1 losers, 0 draw / running)
    steps: int
    ok: bool = True
    error: Optional[str] = None


class EngineEnv:
    def __init__(self, game: str, *, pack: str | None = None, seats: int | None = None,
                 node: str = "node", engine_dir: str | None = None, seed: int = 1):
        here = os.path.dirname(os.path.abspath(__file__))
        engine_dir = engine_dir or os.environ.get("ENGINE_TS_DIR") or os.path.abspath(os.path.join(here, "..", "..", "engine-ts"))
        worker = os.path.join(engine_dir, "dist", "cardengine", "ai", "worker.js")
        if not os.path.exists(worker):
            raise FileNotFoundError(f"AI worker not built: {worker} (run `tsc` in engine-ts)")
        cmd = [node, worker, "--game", game, "--seed", str(seed)]
        if pack:
            cmd += ["--pack", pack]
        if seats:
            cmd += ["--seats", str(seats)]
        self._proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                      text=True, bufsize=1)
        self.info = self._call({"op": "info"})
        self.obs_dim = int(self.info["obsDim"])
        self.obs_version = int(self.info["obsVersion"])

    # -- RPC -------------------------------------------------------------------------------------
    def _call(self, req: dict[str, Any]) -> dict[str, Any]:
        assert self._proc.stdin and self._proc.stdout
        self._proc.stdin.write(json.dumps(req) + "\n")
        self._proc.stdin.flush()
        line = self._proc.stdout.readline()
        if not line:
            err = self._proc.stderr.read() if self._proc.stderr else ""
            raise RuntimeError(f"AI worker exited: {err.strip()}")
        resp = json.loads(line)
        if "error" in resp and "obs" not in resp:
            raise RuntimeError(f"AI worker error: {resp['error']}")
        return resp

    def _state(self, resp: dict[str, Any]) -> State:
        raw = np.frombuffer(base64.b64decode(resp["obs"]), dtype="<f4")
        assert raw.shape[0] == self.obs_dim, f"obs dim {raw.shape[0]} != {self.obs_dim}"
        return State(actor=resp.get("actor"), done=bool(resp.get("done")), obs=raw.astype(np.float32, copy=True),
                     candidates=list(resp.get("candidates") or []), rewards=list(resp.get("rewards") or []),
                     steps=int(resp.get("steps") or 0), ok=bool(resp.get("ok", True)), error=resp.get("error"))

    # -- public API ------------------------------------------------------------------------------
    def reset(self, seed: int = 1, seats: int | None = None) -> State:
        req: dict[str, Any] = {"op": "reset", "seed": int(seed)}
        if seats:
            req["seats"] = int(seats)
        return self._state(self._call(req))

    def step(self, seat: int, index: int) -> State:
        return self._state(self._call({"op": "step", "seat": int(seat), "index": int(index)}))

    def step_bot(self, seat: int, bot: str = "random", seed: int = 1) -> State:
        return self._state(self._call({"op": "step_bot", "seat": int(seat), "bot": bot, "seed": int(seed)}))

    def close(self) -> None:
        try:
            self._call({"op": "quit"})
        except Exception:
            pass
        try:
            self._proc.wait(timeout=2)
        except Exception:
            self._proc.kill()

    def __enter__(self) -> "EngineEnv":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()


if __name__ == "__main__":
    game = sys.argv[1] if len(sys.argv) > 1 else "gomoku"
    pack = sys.argv[2] if len(sys.argv) > 2 else None
    with EngineEnv(game, pack=pack, seed=7) as env:
        s = env.reset(seed=7)
        n = 0
        while not s.done and n < 500:
            s = env.step(s.actor, 0)
            n += 1
        print(f"{game}: {n} steps, done={s.done}, rewards={s.rewards}, obs_dim={env.obs_dim}")
