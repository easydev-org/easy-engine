// SELF-PLAY ARENA — run a full game where bots (or a policy) control seats. Used for:
//   · automatic play-through tests for every game (random bots must reach game over or step cap),
//   · AI vs AI matches / evaluation / RL rollouts (sample one episode: observations, masks, actions).
// Works with a TS GameModule or a wasm GameModule (the GameEnv only needs create/view/intent).
import type { PlayerId } from '../core.js';
import type { GameModule } from '../games/module.js';
import { GameEnv, type StepResult } from './env.js';
import { getBot, type Bot } from './bots.js';
import type { Candidate } from './actions.js';

export interface PlaySeat { bot: Bot | ((env: GameEnv, seat: PlayerId, step: number) => Candidate | undefined) }
export interface EpisodeStep { seat: PlayerId; action: Record<string, unknown>; obs: Float32Array; candidateCount: number }
export interface Episode {
  game: string; seed: number; seats: number; steps: number; done: boolean;
  winner: number | 'draw' | null; rewards: number[];
  log: { seat: number; msg: Record<string, unknown> }[];
  /** optional filled when `record` is true: obs before each action (for imitation/RL) */
  samples?: EpisodeStep[];
}

export interface ArenaOpts {
  seed?: number;
  seats?: number;
  /** bots for each seat (id like 'random'|'heuristic'|'search' or a Bot object / function) */
  bots?: (string | Bot | ((env: GameEnv, seat: PlayerId, step: number) => Candidate | undefined))[];
  /** maximum accepted actions before giving up (safety) */
  maxSteps?: number;
  /** record observations for every action */
  record?: boolean;
  /** called after every accepted action (e.g. for training hooks) */
  onStep?: (env: GameEnv, seat: PlayerId, action: Record<string, unknown>, res: StepResult) => void;
}

/** Play one complete episode. Handles turn-based games AND simultaneous/multi-actor phases (werewolf:
 *  whichever seats currently have a prompt act in seat order each "tick"). */
export function playEpisode(mod: GameModule, opts: ArenaOpts = {}): Episode {
  const seed = (opts.seed ?? 1) >>> 0;
  const seats = Math.max(mod.minSeats, Math.min(mod.maxSeats, opts.seats ?? mod.minSeats));
  const env = new GameEnv(mod, { seed, seats });
  const maxSteps = opts.maxSteps ?? 4000;
  const bots: Bot[] = [];
  for (let s = 0; s < seats; s++) {
    const spec = opts.bots?.[s] ?? 'heuristic';
    if (typeof spec === 'string') bots.push(getBot(spec, seed * 131 + s + 1));
    else if (typeof spec === 'function') bots.push({ id: 'fn', name: 'fn', choose: (e, seat) => spec(e, seat, env.log.length) });
    else bots.push(spec);
  }
  const samples: EpisodeStep[] | undefined = opts.record ? [] : undefined;
  let accepted = 0; let rejectedInRow = 0;
  let tick = 0;
  while (!env.done() && accepted < maxSteps) {
    const actors = env.actors();
    if (!actors.length) {
      // no seat has a prompt and the game is not over: several games use turn.actor while another seat is
      // prompted dynamically; if nobody can act, stop (the test will flag a stuck game).
      break;
    }
    let progressed = false;
    for (const seat of actors) {
      if (env.done()) break;
      const cands = env.candidates(seat);
      if (!cands.length) continue;
      const obs = samples ? env.observe(seat, cands) : undefined;
      const cand = bots[seat]!.choose(env, seat) ?? (cands[0]);
      if (!cand) continue;
      const res = env.step(seat, cand.action);
      if (!res.ok) {
        // fallback: try each candidate until one is accepted (covers hint-generated actions rejected by rules)
        let ok = false;
        for (const c of cands) {
          if (c.key === cand.key) continue;
          const r2 = env.step(seat, c.action);
          if (r2.ok) { accepted++; progressed = true; rejectedInRow = 0; opts.onStep?.(env, seat, c.action, r2); if (samples && obs) samples.push({ seat, action: c.action, obs, candidateCount: cands.length }); ok = true; break; }
        }
        if (!ok) { rejectedInRow++; if (rejectedInRow > 40) break; }
        continue;
      }
      accepted++; progressed = true; rejectedInRow = 0;
      opts.onStep?.(env, seat, cand.action, res);
      if (samples && obs) samples.push({ seat, action: cand.action, obs, candidateCount: cands.length });
    }
    tick++;
    if (!progressed) break;
    if (tick > maxSteps) break;
  }
  const v = env.view(0);
  const winner = v.over ? (v.over.winner as number | 'draw') : null;
  return {
    game: mod.id, seed, seats, steps: accepted, done: !!v.over, winner,
    rewards: env.rewards(), log: env.log.slice(),
    ...(samples ? { samples } : {}),
  };
}

/** Run `n` episodes and aggregate win counts per seat-index/bot (for AI strength evaluation). */
export function evaluateMatch(mod: GameModule, bots: ArenaOpts['bots'], n: number, baseSeed = 1): { episodes: Episode[]; wins: number[]; draws: number; avgSteps: number; finished: number } {
  const episodes: Episode[] = [];
  const wins = new Array((bots?.length ?? 0)).fill(0);
  let draws = 0; let totalSteps = 0; let finished = 0;
  for (let i = 0; i < n; i++) {
    const ep = playEpisode(mod, { seed: (baseSeed + i * 7919) >>> 0, bots });
    episodes.push(ep);
    totalSteps += ep.steps;
    if (ep.done) { finished++; if (ep.winner === 'draw') draws++; else if (typeof ep.winner === 'number') wins[ep.winner] = (wins[ep.winner] ?? 0) + 1; }
  }
  return { episodes, wins, draws, avgSteps: n ? totalSteps / n : 0, finished };
}
