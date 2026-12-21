// ROLLOUT WORKER — runs complete self-play episodes INSIDE Node with the current policy weights, so the
// Python learner only exchanges one message per batch of episodes instead of one RPC per game step.
//
// Protocol (one JSON object per line on stdin / stdout), see tools/train/rollout.py:
//   → {"op":"info"}                                              ← {game, minSeats, maxSeats, obsDim, obsBaseDim, candFeats, boardSize, boardChannels, maxCand}
//   → {"op":"sync","path":"/path/to/policy.bin"}                 ← {ok:true}          load weights exported by tools/train/export_policy.py
//   → {"op":"rollout","count":8,"seedBase":1000,"maxSteps":600,"opponents":["self","random","self"],"greedy":false}
//        ← {ok, episodes:[{done,steps,rewards,perSeat:{w,d,l}}], samples:{n, states, cands, counts, actions, logps, values, returns, seats}}
//          `states` = base64 Float32[n * obsBaseDim]; `cands` = base64 Float32[Σ K_i * candFeats] (variable K per sample,
//          lengths in `counts`); the other arrays are plain JSON lists.
//   → {"op":"eval","count":20,"opponent":"random","seedBase":90000,"maxSteps":600}
//        ← {games, finished, wins, draws, losses, winRate, avgSteps, perSeat:[[w,d,l],...]}
//   → {"op":"quit"}
//
// Candidate expansion / observation / game rules all stay in TypeScript: the Python trainer never
// re-implements them, and the shipped `.wasm` packs are the exact rules the server uses.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { loadWasmPack } from '../games/wasm-registry.js';
import { getGame, type GameModule, type GameView } from '../games/module.js';
import { GameEnv } from './env.js';
import { getBot, rng, type Bot } from './bots.js';
import { observe, boardObserve, OBS_DIM, OBS_VERSION, OBS_BASE_DIM, CAND_FEATS, MAX_CAND, BOARD_SIZE, BOARD_CHANNELS } from './observation.js';
import { PolicyNet, pickFromLogits, slotsOf } from './policy.js';
import { hintsFor } from './hints.js';
import type { Candidate } from './actions.js';
import '../games/register-all.js';

interface Args { game: string; pack?: string; seats?: number; seed?: number }
function parseArgs(argv: string[]): Args {
  const a: Args = { game: '' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--game') a.game = argv[++i] ?? '';
    else if (argv[i] === '--pack') a.pack = argv[++i];
    else if (argv[i] === '--seats') a.seats = Number(argv[++i]);
    else if (argv[i] === '--seed') a.seed = Number(argv[++i]);
  }
  return a;
}

function b64f32(v: Float32Array): string { return Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64'); }

export interface RolloutSample {
  state: Float32Array; cand: Float32Array; seat: number; action: number; logp: number; value: number; ret: number;
  /** per-position policy id (hints.position(view, seat); 0 for generic games) */
  pos: number;
  /** conv (board) policies only: C*S*S board planes + board slot per candidate (-1 = not a cell) */
  board?: Float32Array; slots?: Int32Array;
}
export interface EpisodeResult { done: boolean; steps: number; rewards: number[]; samples: RolloutSample[] }

/** Run one episode: seats with opponents[seat] === 'self' use the policy, others use the named built-in bot. */
export function runEpisode(
  mod: GameModule, net: PolicyNet | null, seed: number, seats: number,
  opponents: string[], maxSteps: number, greedy: boolean, epsilon = 0,
): EpisodeResult {
  const env = new GameEnv(mod, { seed, seats });
  const bots: (Bot | null)[] = [];
  for (let s = 0; s < seats; s++) {
    const o = opponents[s] ?? 'self';
    bots.push(o === 'self' ? null : getBot(o, (seed * 131 + s + 1) >>> 0));
  }
  const samples: RolloutSample[] = [];
  const perSeat: RolloutSample[][] = Array.from({ length: seats }, () => []);
  const hints = hintsFor(mod.id);
  const posOf = (seat: number): number => (hints.position ? hints.position(env.view(seat), seat) : 0);
  const r = rng((seed * 7919 + 17) >>> 0);
  let steps = 0;
  while (!env.done() && steps < maxSteps) {
    const actors = env.actors();
    if (!actors.length) break;
    let progressed = false;
    for (const seat of actors) {
      if (env.done()) break;
      const cands = env.candidates(seat);
      if (!cands.length) continue;
      const bot = bots[seat];
      if (bot) {
        const pick = bot.choose(env, seat);
        if (!pick) continue;
        let res = env.step(seat, pick.action);
        if (!res.ok) {
          for (const c of cands) { if (c.key === pick.key) continue; res = env.step(seat, c.action); if (res.ok) break; }
        }
        if (res.ok) { steps++; progressed = true; }
        continue;
      }
      if (!net) {
        // no policy synced yet: uniform-random "policy" (records samples with logp = -log K, value 0) so the
        // worker can be used as a random baseline and for torch-free smoke tests
        const K = Math.min(cands.length, MAX_CAND);
        const view = env.view(seat);
        const obs = observe(view, cands, env.events);
        const state = obs.subarray(0, OBS_BASE_DIM).slice();
        const cf = obs.subarray(OBS_BASE_DIM, OBS_BASE_DIM + K * CAND_FEATS).slice();
        let index = Math.floor(r() * K);
        let res = env.step(seat, index);
        if (!res.ok) {
          for (let j = 0; j < K; j++) { if (j === index) continue; res = env.step(seat, j); if (res.ok) { index = j; break; } }
        }
        if (!res.ok) continue;
        const logp = -Math.log(K);
        const smp: RolloutSample = { state, cand: cf, seat, action: index, logp, value: 0, ret: 0, pos: posOf(seat) };
        samples.push(smp); perSeat[seat]!.push(smp);
        steps++; progressed = true;
        continue;
      }
      // policy seat: observe → forward → sample → step (fallback through candidates on rule rejection)
      const view = env.view(seat);
      const obs = observe(view, cands, env.events);
      const K = Math.min(cands.length, MAX_CAND);
      const state = obs.subarray(0, OBS_BASE_DIM);
      const cf = obs.subarray(OBS_BASE_DIM, OBS_BASE_DIM + K * CAND_FEATS);
      const arch = net.header.arch;
      const conv = arch.mode === 'conv';
      const board = conv ? boardData(view, cands) : null;
      const slots = conv ? slotsOf(cands) : null;
      const pos = posOf(seat);
      const { logits, value } = net.forward(state, cf, board, slots, pos);
      let { index } = pickFromLogits(logits, { sample: !greedy, seed: (seed * 104729 + steps * 31 + seat + 1) >>> 0 });
      if (epsilon > 0 && r() < epsilon) index = Math.floor(r() * K);
      let chosen = index;
      let res = env.step(seat, index);
      if (!res.ok) {
        for (let j = 0; j < K; j++) {
          if (j === index) continue;
          res = env.step(seat, j);
          if (res.ok) { chosen = j; break; }
        }
      }
      if (!res.ok) { void r; continue; }
      // log-probability of the actually accepted action under the current policy
      const lp = pickFromLogits(logits, { sample: false });
      void lp;
      let max = -Infinity; for (let i = 0; i < K; i++) if (logits[i]! > max) max = logits[i]!;
      let sum = 0; for (let i = 0; i < K; i++) sum += Math.exp(logits[i]! - max);
      const logp = logits[chosen]! - max - Math.log(sum);
      const smp: RolloutSample = { state: state.slice(), cand: cf.slice(), seat, action: chosen, logp, value, ret: 0, pos };
      if (conv && board && slots) {
        smp.board = board.slice();
        smp.slots = slots.slice(0, K);
      }
      samples.push(smp); perSeat[seat]!.push(smp);
      steps++; progressed = true;
    }
    if (!progressed) break;
  }
  const rewards = env.rewards();
  for (let s = 0; s < seats; s++) {
    const ret = s < rewards.length ? rewards[s]! : 0;
    for (const smp of perSeat[s]!) smp.ret = ret;
  }
  return { done: env.done(), steps, rewards, samples };
}

function boardData(view: GameView, cands: Candidate[]): Float32Array {
  return boardObserve(view, cands).data;
}

interface RolloutBatch { ok: boolean; episodes: { done: boolean; steps: number; rewards: number[] }[]; samples: { n: number; states: string; cands: string; counts: number[]; actions: number[]; logps: number[]; values: number[]; returns: number[]; seats: number[]; positions: number[]; boards?: string; slots?: number[] } }

function runBatch(mod: GameModule, net: PolicyNet | null, count: number, seedBase: number, maxSteps: number, opponents: string[], seats: number, greedy: boolean, epsilon = 0): RolloutBatch {
  const all: RolloutSample[] = [];
  const episodes: { done: boolean; steps: number; rewards: number[] }[] = [];
  for (let i = 0; i < count; i++) {
    const ep = runEpisode(mod, net, (seedBase + i * 7919) >>> 0, seats, opponents, maxSteps, greedy, epsilon);
    episodes.push({ done: ep.done, steps: ep.steps, rewards: ep.rewards });
    for (const s of ep.samples) all.push(s);
  }
  const n = all.length;
  const states = new Float32Array(n * OBS_BASE_DIM);
  let totalCand = 0; for (const s of all) totalCand += s.cand.length;
  const cands = new Float32Array(totalCand);
  const counts: number[] = [], actions: number[] = [], logps: number[] = [], values: number[] = [], returns: number[] = [], seatList: number[] = [], posList: number[] = [];
  let sp = 0, cp = 0;
  for (const s of all) {
    states.set(s.state, sp); sp += s.state.length;
    cands.set(s.cand, cp); cp += s.cand.length;
    counts.push(s.cand.length / CAND_FEATS);
    actions.push(s.action); logps.push(s.logp); values.push(s.value); returns.push(s.ret); seatList.push(s.seat); posList.push(s.pos ?? 0);
  }
  const hasBoard = all.length > 0 && !!all[0]!.board;
  let boardsB64: string | undefined; let slotsFlat: number[] | undefined;
  if (hasBoard) {
    const bs = all[0]!.board!.length;
    const allBoards = new Float32Array(n * bs);
    let bp = 0; slotsFlat = [];
    for (const s of all) {
      allBoards.set(s.board!, bp); bp += bs;
      const k = s.cand.length / CAND_FEATS;
      const sl = s.slots ?? new Int32Array(k).fill(-1);
      for (let i = 0; i < k; i++) slotsFlat.push(sl[i] ?? -1);
    }
    boardsB64 = b64f32(allBoards);
  }
  return { ok: true, episodes, samples: { n, states: b64f32(states), cands: b64f32(cands), counts, actions, logps, values, returns, seats: seatList, positions: posList,
    ...(hasBoard ? { boards: boardsB64, slots: slotsFlat } : {}) } };
}

function runEval(mod: GameModule, net: PolicyNet | null, count: number, opponent: string, seedBase: number, maxSteps: number, seats: number): Record<string, unknown> {
  let wins = 0, draws = 0, losses = 0, finished = 0, stepsTotal = 0;
  const perSeat: number[][] = Array.from({ length: seats }, () => [0, 0, 0]);
  const perPos: Record<string, number[]> = {};
  const hints = hintsFor(mod.id);
  for (let g = 0; g < count; g++) {
    const mySeat = seats < 2 ? 0 : g % seats;
    const opponents: string[] = new Array(seats).fill(opponent);
    opponents[mySeat] = 'self';
    const ep = runEpisode(mod, net, (seedBase + g * 7919) >>> 0, seats, opponents, maxSteps, true);
    stepsTotal += ep.steps;
    const r = ep.rewards[mySeat] ?? 0;
    // position of the policy seat in this game (from the first sample it took, or the hints on a fresh env)
    const pos = ep.samples.length ? ep.samples[0]!.pos : 0;
    void hints;
    perPos[pos] = perPos[pos] ?? [0, 0, 0];
    if (ep.done) finished++;
    if (ep.done && r > 0) { wins++; perSeat[mySeat]![0]!++; perPos[pos]![0]!++; }
    else if (ep.done && r < 0) { losses++; perSeat[mySeat]![2]!++; perPos[pos]![2]!++; }
    else if (ep.done) { draws++; perSeat[mySeat]![1]!++; perPos[pos]![1]!++; }
    else { losses++; perSeat[mySeat]![2]!++; perPos[pos]![2]!++; }
  }
  return { games: count, finished, wins, draws, losses, winRate: wins / Math.max(1, count), avgSteps: stepsTotal / Math.max(1, count), perSeat, perPos };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.game) { process.stderr.write('usage: rollout.js --game <id> [--pack <wasm>] [--seats n]\n'); process.exit(2); }
  let mod: GameModule;
  if (args.pack) {
    const metaPath = args.pack.replace(/\.wasm$/, '.meta.json');
    let meta: Record<string, unknown> = {};
    try { meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>; } catch { /* optional */ }
    mod = await loadWasmPack(args.pack, { ...(meta as object), id: args.game });
  } else {
    const g = getGame(args.game);
    if (!g) { process.stderr.write(`unknown game: ${args.game}\n`); process.exit(2); }
    mod = g;
  }
  let net: PolicyNet | null = null;
  const out = (o: unknown): void => { process.stdout.write(JSON.stringify(o) + '\n'); };
  const rl = createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (line: string) => {
    if (!line.trim()) return;
    let req: Record<string, unknown>;
    try { req = JSON.parse(line) as Record<string, unknown>; } catch { out({ error: 'bad json' }); return; }
    try {
      const op = String(req.op ?? '');
      if (op === 'quit') { out({ ok: true }); rl.close(); return; }
      if (op === 'info') {
        out({ game: mod.id, minSeats: mod.minSeats, maxSeats: mod.maxSeats, obsDim: OBS_DIM, obsVersion: OBS_VERSION,
              obsBaseDim: OBS_BASE_DIM, candFeats: CAND_FEATS, maxCand: MAX_CAND, boardSize: BOARD_SIZE, boardChannels: BOARD_CHANNELS,
              boardDim: BOARD_SIZE * BOARD_SIZE * BOARD_CHANNELS });
        return;
      }
      if (op === 'sync') {
        net = PolicyNet.load(String(req.path));
        out({ ok: true, arch: net.header.arch, meta: net.header.meta });
        return;
      }
      if (op === 'rollout') {
        const count = Math.max(1, Number(req.count ?? 1));
        const seats = Number(req.seats ?? args.seats ?? mod.minSeats);
        const seedBase = Number(req.seedBase ?? 1) >>> 0;
        const maxSteps = Number(req.maxSteps ?? 800);
        const greedy = !!req.greedy;
        const opp = Array.isArray(req.opponents) ? (req.opponents as string[]) : [];
        out(runBatch(mod, net, count, seedBase, maxSteps, opp, seats, greedy, Number(req.epsilon ?? 0)));
        return;
      }
      if (op === 'eval') {
        const count = Math.max(1, Number(req.count ?? 10));
        const seats = Number(req.seats ?? args.seats ?? mod.minSeats);
        out(runEval(mod, net, count, String(req.opponent ?? 'random'), Number(req.seedBase ?? 90000) >>> 0, Number(req.maxSteps ?? 800), seats));
        return;
      }
      out({ error: `unknown op: ${op}` });
    } catch (e) {
      out({ error: String(e) });
    }
  });
  rl.on('close', () => process.exit(0));
  process.stderr.write(`ai-rollout ready: ${mod.id} (obsDim=${OBS_DIM})\n`);
}

void main();
