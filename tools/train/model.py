"""Policy network for engine-ts AI (shared architecture with engine-ts/src/cardengine/ai/policy.ts v3).

Two modes:
  · 'mlp'  (cards / text games): MLP trunk over state features + per-candidate encoder + pointer head.
  · 'conv' (grid boards): 3×3 conv+ReLU stack over the 4 board planes → 1×1 conv gives one logit per board
    cell; candidate logits gather the cell logits at each candidate's slot (AlphaZero-style). The value
    head uses global-average-pooled conv features + a small state trunk.

`state` = observe(view, cands)[0:obsBaseDim]; `cand` = 12-float candidate features; `mask` marks the K
candidates; `board` = [B, C, S, S] planes (conv mode); `slots` = [B, K] board slot per candidate (-1 none).
"""
from __future__ import annotations

import torch
import torch.nn as nn


class Policy(nn.Module):
    def __init__(self, state_dim: int, cand_feats: int, *, mode: str = "mlp", hidden: int = 256,
                 trunk: list[int] | None = None, cand_hidden: int = 64, conv: list[int] | None = None,
                 board_size: int = 15, board_channels: int = 4, head: list[int] | None = None,
                 critic: list[int] | None = None):
        super().__init__()
        self.mode = mode
        self.state_dim = state_dim
        self.cand_feats = cand_feats
        self.board_size = board_size
        self.board_channels = board_channels
        self.trunk_dims = list(trunk or [hidden, hidden])
        if mode == "conv":
            if not conv:
                raise ValueError("conv mode requires conv channel list")
            layers: list[nn.Module] = []
            cin = board_channels
            for cout in conv:
                layers += [nn.Conv2d(cin, cout, kernel_size=3, padding=1), nn.ReLU()]
                cin = cout
            self.conv = nn.ModuleList(layers)
            self.cell_head = nn.Conv2d(cin, 1, kernel_size=1)
            self.state_trunk = nn.Sequential(*[nn.Sequential(nn.Linear(a, b), nn.ReLU()) for a, b in
                                                zip([state_dim] + self.trunk_dims[:-1], self.trunk_dims)])
            pool_in = cin + self.trunk_dims[-1]
            cd = [pool_in] + list(critic or [hidden]) + [1]
            self.critic = nn.ModuleList([nn.Sequential(nn.Linear(cd[i], cd[i + 1]), nn.ReLU()) for i in range(len(cd) - 2)]
                                        + [nn.Linear(cd[-2], cd[-1])])
            self.cand = None
            self.head = None
            self.arch = {"mode": "conv", "stateDim": state_dim, "candIn": cand_feats, "candHidden": 0,
                         "trunk": self.trunk_dims, "conv": [int(c) for c in conv], "head": [],
                         "critic": cd, "patch": 0}
        else:
            self.conv = None
            self.cell_head = None
            self.state_trunk = None
            self.trunk = nn.Sequential(*[nn.Sequential(nn.Linear(a, b), nn.ReLU()) for a, b in
                                         zip([state_dim] + self.trunk_dims[:-1], self.trunk_dims)])
            self.cand = nn.Sequential(nn.Linear(cand_feats, cand_hidden), nn.ReLU())
            h_dim = self.trunk_dims[-1]
            hd = [h_dim + cand_hidden] + list(head or [hidden, 64]) + [1]
            self.head = nn.ModuleList([nn.Sequential(nn.Linear(hd[i], hd[i + 1]), nn.ReLU()) for i in range(len(hd) - 2)]
                                      + [nn.Linear(hd[-2], hd[-1])])
            cd = [h_dim] + list(critic or [hidden]) + [1]
            self.critic = nn.ModuleList([nn.Sequential(nn.Linear(cd[i], cd[i + 1]), nn.ReLU()) for i in range(len(cd) - 2)]
                                        + [nn.Linear(cd[-2], cd[-1])])
            self.arch = {"mode": "mlp", "stateDim": state_dim, "candIn": cand_feats, "candHidden": cand_hidden,
                         "trunk": self.trunk_dims, "conv": None, "head": hd, "critic": cd, "patch": 0}

    def forward(self, state, cand, mask, board=None, slots=None, pos=None):
        if self.mode == "conv":
            x = board
            for layer in self.conv:
                x = layer(x)                                      # [B, C, S, S]
            cells = self.cell_head(x).reshape(x.shape[0], -1)    # [B, S*S]
            idx = slots.clamp(min=0)
            logits = cells.gather(1, idx)
            logits = torch.where(slots >= 0, logits, torch.zeros_like(logits))
            logits = logits.masked_fill(~mask, -1e9)
            pooled = x.mean(dim=(2, 3))                           # [B, C]
            hs = self.state_trunk(state)
            h = torch.cat([pooled, hs], dim=-1)
            v = h
            for layer in self.critic:
                v = layer(v)
            return logits, v.squeeze(-1)
        h = self.trunk(state)
        v = h
        for layer in self.critic:
            v = layer(v)
        value = v.squeeze(-1)
        e = self.cand(cand)
        hh = h.unsqueeze(1).expand(-1, e.shape[1], -1)
        z = torch.cat([hh, e], dim=-1)
        for layer in self.head:
            z = layer(z)
        logits = z.squeeze(-1).masked_fill(~mask, -1e9)
        return logits, value


def build_model(meta: dict, **kw) -> Policy:
    return Policy(int(meta["obsBaseDim"]), int(meta["candFeats"]), mode=meta.get("mode", "mlp"),
                  hidden=int(kw.get("hidden", meta.get("hidden", 256))), trunk=kw.get("trunk"),
                  cand_hidden=int(kw.get("cand_hidden", meta.get("candHidden", 64))),
                  conv=kw.get("conv", meta.get("conv")), board_size=int(meta.get("boardSize", 15)),
                  board_channels=int(meta.get("boardChannels", 4)), head=kw.get("head"), critic=kw.get("critic"))


def param_count(model: Policy) -> int:
    return sum(p.numel() for p in model.parameters())


class MultiPosition(nn.Module):
    """One Policy network per game position (e.g. 斗地主 landlord=0 / farmer=1). `positions` is a list of
    meta dicts; the forward dispatches by a per-sample `pos` tensor (long [B]) and returns logits/value
    for all samples (each computed by its position's network)."""
    def __init__(self, metas: list[dict]):
        super().__init__()
        self.metas = metas
        self.nets = nn.ModuleList([build_model(meta) for meta in metas])

    def forward(self, state, cand, mask, board=None, slots=None, pos=None):
        # state [B,D], cand [B,K,F], mask [B,K], pos [B] long
        out_logits = None
        out_value = None
        if pos is None:
            return self.nets[0](state, cand, mask, board, slots)
        logits_list = []; value_list = []
        # compute each position's subset and scatter back in original order
        idx_all = torch.arange(state.shape[0], device=state.device)
        logits = torch.zeros(state.shape[0], cand.shape[1], device=state.device)
        value = torch.zeros(state.shape[0], device=state.device)
        for p, net in enumerate(self.nets):
            sel = idx_all[pos == p]
            if sel.numel() == 0:
                continue
            b = board[sel] if board is not None else None
            sl = slots[sel] if slots is not None else None
            l, v = net(state[sel], cand[sel], mask[sel], b, sl)
            logits[sel] = l
            value[sel] = v
        return logits, value


def build_multi(meta: dict, positions: int, **kw) -> MultiPosition:
    metas = []
    for _ in range(max(1, positions)):
        mm = dict(meta)
        mm["mode"] = meta.get("mode", "mlp")
        mm["conv"] = kw.get("conv", meta.get("conv"))
        mm["hidden"] = kw.get("hidden", meta.get("hidden", 256))
        mm["candHidden"] = kw.get("cand_hidden", meta.get("candHidden", 64))
        mm["boardSize"] = meta.get("boardSize", 15)
        mm["boardChannels"] = meta.get("boardChannels", 4)
        metas.append(mm)
    return MultiPosition(metas)
