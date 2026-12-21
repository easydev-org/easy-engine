// AI ENV WORKER — a line-delimited JSON RPC process that exposes one GameEnv to external trainers
// (tools/train/*.py). Keeping candidate expansion + observation in TypeScript means the Python trainer
// shares ONE definition with the bots/server/browser; nothing about the rules is re-implemented in Python.
//
// Protocol (one JSON object per line on stdin / stdout):
//   → {"op":"reset","seed":1,"seats":2}                ← {"actor":0,"done":false,"obs":"<f32 base64>","candidates":["<key>",…],"rewards":[…],"steps":0}
//   → {"op":"step","seat":0,"index":3}                 ← same state object (actor = next seat, or null when done)
//   → {"op":"step_bot","seat":0,"bot":"random","seed":1} ← same state object (bot plays one action)
//   → {"op":"info"}                                    ← {"game":…,"seats":…,"obsDim":…,"obsVersion":1}
//   → {"op":"quit"}
// `obs` is the masked Float32Array (little-endian) for the current `actor` (or seat 0 when done).
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { loadWasmPack } from '../games/wasm-registry.js';
import { getGame } from '../games/module.js';
import { GameEnv } from './env.js';
import { getBot } from './bots.js';
import { observe, OBS_DIM, OBS_VERSION, OBS_BASE_DIM, CAND_FEATS, CAND_OFFSET, MASK_OFFSET } from './observation.js';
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

function f32b64(v: Float32Array): string { return Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64'); }

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.game) { process.stderr.write('usage: worker.js --game <id> [--pack <wasm>] [--seats n]\n'); process.exit(2); }
  let mod;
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
  let env: GameEnv | undefined;
  const out = (o: unknown): void => { process.stdout.write(JSON.stringify(o) + '\n'); };
  const state = () => {
    if (!env) return { error: 'no env (send reset first)' };
    const done = env.done();
    const actor = done ? null : env.actors()[0] ?? null;
    const obsSeat = actor ?? 0;
    const cands = actor !== null ? env.candidates(actor) : [];
    return {
      actor, done, obs: f32b64(observe(env.view(obsSeat), cands, env.events)), candidates: cands.map((c) => c.key),
      rewards: env.rewards(), steps: env.log.length, obsDim: OBS_DIM, obsVersion: OBS_VERSION,
      obsBaseDim: OBS_BASE_DIM, candFeats: CAND_FEATS, candOffset: CAND_OFFSET, maskOffset: MASK_OFFSET,
      nCandidates: cands.length,
    };
  };
  const rl = createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (line: string) => {
    if (!line.trim()) return;
    let req: Record<string, unknown>;
    try { req = JSON.parse(line) as Record<string, unknown>; } catch { out({ error: 'bad json' }); return; }
    try {
      const op = String(req.op ?? '');
      if (op === 'quit') { out({ ok: true }); rl.close(); return; }
      if (op === 'info') { out({ game: mod.id, minSeats: mod.minSeats, maxSeats: mod.maxSeats, obsDim: OBS_DIM, obsVersion: OBS_VERSION, obsBaseDim: OBS_BASE_DIM, candFeats: CAND_FEATS, candOffset: CAND_OFFSET, maskOffset: MASK_OFFSET }); return; }
      if (op === 'reset') {
        const seed = Number(req.seed ?? args.seed ?? 1) >>> 0;
        const seats = Number(req.seats ?? args.seats ?? mod.minSeats);
        env = new GameEnv(mod, { seed, seats });
        out(state()); return;
      }
      if (op === 'step') {
        if (!env) { out({ error: 'no env' }); return; }
        const seat = Number(req.seat);
        const index = Number(req.index);
        const res = env.step(seat, index);
        out({ ...state(), ok: res.ok, ...(res.error ? { error: res.error } : {}) }); return;
      }
      if (op === 'step_bot') {
        if (!env) { out({ error: 'no env' }); return; }
        const seat = Number(req.seat);
        const bot = getBot(String(req.bot ?? 'random'), Number(req.seed ?? 1));
        const cands = env.candidates(seat);
        const pick = bot.choose(env, seat);
        if (!pick || !cands.length) { out({ ...state(), ok: false, error: 'no candidate' }); return; }
        // try the bot's pick first, then the remaining candidates in order (games with hint candidates that
        // the rules reject, e.g. doudizhu combinations that cannot beat the last hand)
        let res = env.step(seat, pick.action);
        if (!res.ok) {
          for (const c of cands) {
            if (c.key === pick.key) continue;
            res = env.step(seat, c.action);
            if (res.ok) break;
          }
        }
        out({ ...state(), ok: res.ok, ...(res.error ? { error: res.error } : {}) }); return;
      }
      out({ error: `unknown op: ${op}` });
    } catch (e) {
      out({ error: String(e) });
    }
  });
  rl.on('close', () => process.exit(0));
  process.stderr.write(`ai-worker ready: ${mod.id} (obsDim=${OBS_DIM})\n`);
}

void main();
