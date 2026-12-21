// Built-in bots (no ML): random legal, greedy heuristic, and shallow search (1-ply lookahead).
// They run on the same GameEnv as RL training, so a trained Policy plugs into the same seat slot.
import type { GameEnv } from './env.js';
import type { Candidate } from './actions.js';
import { hintsFor } from './hints.js';
import type { PlayerId } from '../core.js';

export interface Bot {
  id: string;
  name: string;
  choose(env: GameEnv, seat: PlayerId): Candidate | undefined;
}

/** Deterministic PRNG (mulberry32) for reproducible bots. */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export const randomBot = (seed = 1): Bot => {
  const r = rng(seed);
  return { id: 'random', name: '随机', choose(env, seat) { const c = env.candidates(seat); if (!c.length) return undefined; return c[Math.floor(r() * c.length)]; } };
};

/** Heuristic bot: per-game scoreAction prior, falls back to a generic priority (avoid pass/end if other
 *  actions exist, prefer targets with high value, prefer non-empty selections). */
/** Heuristic pick among a candidate list for a view + event history (shared by the heuristic bot, the
 *  server room bots and the browser local AI seats). `r` adds a tiny tie-break jitter. */
export function pickHeuristicAction(
  view: ReturnType<GameEnv['view']>, candidates: Candidate[], events: { seat: number; type: string; items: { name?: string; rank?: string; suit?: string; kind?: string }[]; target?: number; slot?: number }[],
  gameId: string, r: () => number = () => 0,
): Candidate | undefined {
  if (!candidates.length) return undefined;
  const hints = hintsFor(gameId);
  const scored = candidates.map((cand) => ({
    cand,
    s: (hints.scoreAction ? hints.scoreAction(view, cand.action, events as never) : 0) + genericScore(cand.action) + r() * 0.01,
  }));
  scored.sort((a, b) => b.s - a.s);
  return scored[0]!.cand;
}

export const heuristicBot = (seed = 1): Bot => {
  const r = rng(seed);
  return {
    id: 'heuristic', name: '启发式',
    choose(env, seat) {
      const c = env.candidates(seat); if (!c.length) return undefined;
      return pickHeuristicAction(env.view(seat), c, env.events, env.mod.id, r);
    },
  };
};

function genericScore(a: Record<string, unknown>): number {
  const t = String(a.type ?? '');
  let s = 0;
  if (t === 'pass') s -= 2;
  if (t === 'end') s -= 3;
  if (t === 'draw') s -= 1;
  if (Array.isArray(a.uids)) s += a.uids.length * 0.5;
  if (a.target !== undefined) s += 0.2;
  if (t === 'bid') s += Number((a as { value?: number }).value ?? 0);
  return s;
}

/** 1-ply lookahead: try every candidate on a clone, score the resulting position by a simple board/view
 *  heuristic (opponent's available actions / own advantage signals), pick the best. Falls back to heuristic. */
export const searchBot = (seed = 1): Bot => {
  const r = rng(seed);
  const base = heuristicBot(seed);
  return {
    id: 'search', name: '浅层搜索',
    choose(env, seat) {
      const cands = env.candidates(seat); if (!cands.length) return undefined;
      if (cands.length > 60) return base.choose(env, seat);
      let best: Candidate | undefined; let bestScore = -Infinity;
      for (const cand of cands) {
        const e = env.clone();
        const res = e.step(seat, cand.action);
        if (!res.ok) continue;
        let score = 0;
        if (res.done) score = (res.rewards[seat] ?? 0) * 100;
        else {
          const v = e.view(seat);
          score = evaluateSeat(v, seat, env.mod.id);
        }
        score += r() * 0.05;
        if (score > bestScore) { bestScore = score; best = cand; }
      }
      return best ?? base.choose(env, seat);
    },
  };
};

/** Tiny evaluation: own hand size / board pieces / opponent threats. Deliberately generic. */
function evaluateSeat(v: ReturnType<GameEnv['view']>, seat: number, game: string): number {
  const me = v.seats.find((s) => s.seat === seat);
  let score = 0;
  // fewer own cards is better for shedding games (UNO, doudizhu, gofish...), more own pieces for boards
  if (v.cells && v.cells.length) {
    let mine = 0, opp = 0;
    for (const c of v.cells) { const occ = (c as { occupied?: number }).occupied; if (occ !== undefined) { mine += 0; } }
    void mine; void opp;
    score += v.seats.filter((s) => s.alive).length * 0.01;
  } else if (me) {
    score -= me.handCount * 0.15;
  }
  const oppCount = v.seats.filter((s) => s.seat !== seat && s.alive).length;
  score += oppCount * -0.05;
  if (v.prompt?.yours) score += 0.01;
  void game;
  return score;
}

export const BOTS: Record<string, (seed?: number) => Bot> = { random: randomBot, heuristic: heuristicBot, search: searchBot };
export function getBot(id: string, seed = 1): Bot { return (BOTS[id] ?? heuristicBot)(seed); }
