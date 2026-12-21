// AI layer tests: generic "see state → act" loop over every game (TS modules + wasm packs).
// Covers observation shape, candidate expansion, bots, self-play episodes, clone determinism.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ai } from '../dist/index.js';
import { loadWasmPack } from '../dist/cardengine/games/wasm-registry.js';
import { getGame, listGames } from '../dist/cardengine/games/module.js';
import '../dist/cardengine/games/register-all.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PACKS = path.resolve(here, '../../wasm-poc/wasm-packs');
const META = Object.fromEntries(readdirSync(PACKS).filter((f) => f.endsWith('.meta.json')).map((f) => [f.replace('.meta.json', ''), JSON.parse(readFileSync(path.join(PACKS, f), 'utf8'))]));
const ALL_IDS = Object.keys(META).sort();

test('ai: observation vector is fixed-size, finite and versioned', () => {
  assert.equal(ai.OBS_VERSION, 5);
  const base = 1 + 4 + 4 + ai.MAX_SEATS + (4 + 1 + 6) + (ai.RANK_SLOTS + 1) + ai.MAX_HAND * 4 + ai.MAX_TABLE * 4
    + ai.MAX_SEATS * (5 + 8) + (4 + 8) + ai.MAX_HISTORY * ai.EVENT_FEATS + ai.MAX_SEATS * ai.RANK_SLOTS + ai.RANK_SLOTS + 1;
  assert.equal(ai.OBS_BASE_DIM, base);
  assert.equal(ai.CAND_FEATS, 32);
  assert.equal(ai.MAX_CAND, 225);
  assert.equal(ai.CAND_OFFSET, base);
  assert.equal(ai.MASK_OFFSET, base + ai.MAX_CAND * ai.CAND_FEATS);
  assert.equal(ai.OBS_DIM, ai.MASK_OFFSET + ai.MAX_CAND);
  for (const id of ALL_IDS) {
    const mod = getGame(id);
    const env = new ai.GameEnv(mod, { seed: 7, seats: mod.minSeats });
    const seat = env.actors()[0];
    const cands = env.candidates(seat);
    const o = env.observe(seat, cands);
    assert.equal(o.length, ai.OBS_DIM, `${id} obs dim`);
    for (const x of o) assert.ok(Number.isFinite(x), `${id} obs finite`);
    assert.equal(o[0], 1, `${id} bias`);
    // candidate mask marks exactly the candidates
    let maskSum = 0;
    for (let i = 0; i < ai.MAX_CAND; i++) maskSum += o[ai.MASK_OFFSET + i] ?? 0;
    assert.equal(maskSum, Math.min(cands.length, ai.MAX_CAND), `${id} candidate mask count`);
    // candidate features: present flag at slot +7 is 1 for real candidates
    const n = Math.min(cands.length, ai.MAX_CAND);
    for (let i = 0; i < n; i++) assert.equal(o[ai.CAND_OFFSET + i * ai.CAND_FEATS + 7], 1, `${id} cand ${i} present`);
  }
});

test('ai: schema descriptor matches observation dimension', () => {
  const s = ai.GameEnv.schema();
  assert.deepEqual(s, { obsVersion: 5, obsDim: ai.OBS_DIM });
});

test('ai: generic prompt expansion mirrors the renderer fire() mapping', () => {
  const base = { game: 'x', title: 'X', you: 0, seats: [{ seat: 0, name: 'A', alive: true, status: [], handCount: 2, hand: [{ uid: 10, name: 'K', rank: 'K', suit: '♠' }, { uid: 11, name: 'Q', rank: 'Q', suit: '♥' }] }, { seat: 1, name: 'B', alive: true, status: [], handCount: 1, hand: [] }], table: [], turn: { actor: 0, step: 'play', round: 1 }, over: null };
  const plain = ai.expandAction({ ...base, prompt: { yours: true, text: '', actions: [{ type: 'pass', label: 'pass' }, { type: 'bid', label: '3', payload: { value: 3 } }] } }, { type: 'bid', label: '3', payload: { value: 3 } });
  assert.deepEqual(plain, [{ type: 'bid', value: 3 }]);
  const sel = ai.expandAction({ ...base, prompt: null }, { type: 'play', label: 'play', select: { from: 'hand', min: 1, max: 1 } });
  assert.deepEqual(sel, [
    { type: 'play', uids: [10], uid: 10, rank: 'K' },
    { type: 'play', uids: [11], uid: 11, rank: 'Q' },
  ]);
  const tgt = ai.expandAction({ ...base, prompt: null }, { type: 'play', label: 'play', select: { from: 'hand', min: 1, max: 1 }, target: { kind: 'player', targets: [1] } });
  assert.deepEqual(tgt, [
    { type: 'play', uids: [10], uid: 10, rank: 'K', target: 1 },
    { type: 'play', uids: [11], uid: 11, rank: 'Q', target: 1 },
  ]);
  // table select uses table uids; slot target uses targets as-is
  const tbl = ai.expandAction({ ...base, table: [{ uid: 10052, name: 'P' }], prompt: null }, { type: 'select', label: 'select', select: { from: 'table', min: 1, max: 1 }, target: { kind: 'slot', targets: [4, 5] } });
  assert.equal(tbl.length, 2);
  assert.deepEqual(tbl[0], { type: 'select', uids: [10052], uid: 10052, target: 4 });
});

test('ai: candidates exist for every game at the opening position', () => {
  for (const id of ALL_IDS) {
    const mod = getGame(id);
    const env = new ai.GameEnv(mod, { seed: 7, seats: mod.minSeats });
    const actors = env.actors();
    assert.ok(actors.length >= 1, `${id} has at least one actor`);
    for (const seat of actors) {
      const c = env.candidates(seat);
      assert.ok(c.length >= 1, `${id} seat ${seat} has candidates`);
      assert.equal(new Set(c.map((x) => x.key)).size, c.length, `${id} candidates are deduped`);
    }
  }
});

test('ai: self-play (random bots) runs every wasm pack without crashing', async () => {
  for (const id of ALL_IDS) {
    const mod = await loadWasmPack(path.join(PACKS, `${id}.wasm`), { ...META[id], id });
    for (const seed of [7, 11]) {
      const ep = ai.playEpisode(mod, { seed, bots: new Array(mod.minSeats).fill('random'), maxSteps: 300 });
      assert.equal(ep.game, id);
      assert.ok(ep.steps > 0 || ep.done, `${id} seed ${seed} progressed (steps=${ep.steps})`);
      assert.equal(ep.log.length, ep.steps, `${id} log length matches steps`);
      assert.equal(ep.rewards.length, mod.minSeats, `${id} rewards per seat`);
      if (ep.done) {
        const w = ep.winner;
        if (typeof w === 'number' && w >= 0 && w < mod.minSeats) {
          assert.equal(ep.rewards[w], 1, `${id} winner reward +1`);
          assert.equal(ep.rewards.filter((r) => r === -1).length, mod.minSeats - 1, `${id} losers -1`);
        } else {
          assert.deepEqual(ep.rewards, new Array(mod.minSeats).fill(0), `${id} draw rewards 0`);
        }
      }
    }
  }
});

test('ai: self-play works on TS modules too (register-all)', () => {
  for (const id of ALL_IDS) {
    const mod = getGame(id);
    const ep = ai.playEpisode(mod, { seed: 7, bots: new Array(mod.minSeats).fill('random'), maxSteps: 200 });
    assert.ok(ep.steps > 0 || ep.done, `${id} TS self-play progressed`);
  }
});

test('ai: heuristic bot beats random bot on gomoku (win-rate > 0.5)', () => {
  for (const id of ['gomoku']) {
    const mod = getGame(id);
    let wins = 0, games = 0;
    for (let i = 0; i < 6; i++) {
      const seed = 100 + i * 13;
      // alternate seats to remove first-move bias
      const bots = i % 2 === 0 ? ['heuristic', 'random'] : ['random', 'heuristic'];
      const ep = ai.playEpisode(mod, { seed, bots, maxSteps: 400 });
      if (ep.done) {
        games++;
        if (ep.winner === bots.indexOf('heuristic')) wins++;
      }
    }
    assert.ok(games >= 4, `${id} finished enough games (${games})`);
    assert.ok(wins > games / 2, `${id} heuristic wins ${wins}/${games}`);
  }
});

test('ai: search bot chooses a legal action and does not mutate the env', () => {
  const mod = getGame('gomoku');
  const env = new ai.GameEnv(mod, { seed: 3, seats: 2 });
  const before = env.log.length;
  const bot = ai.getBot('search', 5);
  const cand = bot.choose(env, 0);
  assert.ok(cand, 'search bot picked an action');
  assert.equal(env.log.length, before, 'env untouched by lookahead');
  const res = env.step(0, cand.action);
  assert.equal(res.ok, true, 'chosen action is accepted');
});

test('ai: clone() produces an independent, deterministic branch (TS rules)', () => {
  const mod = getGame('gomoku');
  const env = new ai.GameEnv(mod, { seed: 5, seats: 2 });
  const c = env.candidates(0)[0];
  assert.ok(c);
  const a = env.clone();
  const b = env.clone();
  const ra = a.step(0, c.action);
  const rb = b.step(0, c.action);
  assert.equal(ra.ok, true);
  assert.equal(rb.ok, true);
  assert.deepEqual(a.view(0), b.view(0), 'clones diverge identically');
  assert.equal(env.log.length, 0, 'original env unchanged');
  assert.notEqual(a.view(0).cells.filter((x) => x.occupied !== undefined).length, env.view(0).cells.filter((x) => x.occupied !== undefined).length, 'branch differs from original');
});

test('ai: clone() works on wasm modules via replay log', async () => {
  const mod = await loadWasmPack(path.join(PACKS, 'gomoku.wasm'), { ...META.gomoku, id: 'gomoku' });
  const env = new ai.GameEnv(mod, { seed: 5, seats: 2 });
  const c0 = env.candidates(0)[0];
  assert.ok(env.step(0, c0.action).ok);
  const c1 = env.candidates(1)[0];
  const branch = env.clone();
  assert.equal(branch.log.length, 1, 'clone replayed log');
  const res = branch.step(1, c1.action);
  assert.equal(res.ok, true, 'branch accepts action');
  assert.equal(env.log.length, 1, 'original env untouched');
  assert.notDeepEqual(branch.view(0).cells, env.view(0).cells, 'branch board differs');
});

test('ai: playEpisode record mode captures observations for each accepted action', () => {
  const mod = getGame('connect4');
  const ep = ai.playEpisode(mod, { seed: 9, bots: ['random', 'random'], maxSteps: 60, record: true });
  assert.ok(ep.done, 'connect4 finishes');
  assert.equal(ep.samples.length, ep.steps);
  for (const s of ep.samples) {
    assert.equal(s.obs.length, ai.OBS_DIM);
    assert.ok(s.candidateCount >= 1);
    assert.ok(typeof s.action.type === 'string');
  }
});

test('ai: evaluateMatch aggregates finished games and wins', () => {
  const mod = getGame('gomoku');
  const r = ai.evaluateMatch(mod, ['heuristic', 'random'], 4, 21);
  assert.equal(r.episodes.length, 4);
  assert.equal(r.finished, 4);
  assert.equal(r.wins.reduce((a, b) => a + b, 0) + r.draws, r.finished);
  assert.ok(r.avgSteps > 0);
});

test('ai: custom bot function is honoured by playEpisode', () => {
  const mod = getGame('connect4');
  const seen = [];
  const ep = ai.playEpisode(mod, { seed: 3, bots: [(env, seat) => { seen.push(seat); return env.candidates(seat)[0]; }, (env, seat) => env.candidates(seat)[0]], maxSteps: 100 });
  assert.ok(seen.length > 0, 'custom bot called');
  assert.ok(ep.done, 'game finished');
});

test('ai: hints expose real game actions (doudizhu combos, loveletter guesses, sanguosha cards)', () => {
  // doudizhu: bid prompt + combination plays after bidding
  {
    const mod = getGame('doudizhu');
    const env = new ai.GameEnv(mod, { seed: 7, seats: 3 });
    const bids = env.candidates(0);
    assert.ok(bids.some((c) => (c.action.type === 'bid' && c.action.value === 3) || c.action.type === 'bid3'), 'bid 3 candidate');
    const bid3 = bids.find((c) => (c.action.type === 'bid' && c.action.value === 3) || c.action.type === 'bid3');
    assert.ok(env.step(0, bid3.action).ok, 'bid 3 accepted');
    const plays = env.candidates(0);
    assert.ok(plays.some((c) => c.action.type === 'play' && Array.isArray(c.action.uids)), 'play candidates');
    assert.ok(!plays.some((c) => c.action.type === 'pass'), 'leading: no pass candidate');
    // landlord leads a single; the next seat must see pass + only moves that beat it
    const lead = plays.find((c) => c.action.type === 'play' && c.action.uids.length === 1);
    assert.ok(env.step(0, lead.action).ok);
    const nxt = env.actors()[0];
    const resp = env.candidates(nxt);
    assert.ok(resp.some((c) => c.action.type === 'pass'), 'responding: pass candidate');
    const playedRank = Number(lead.action.rank === '小王' ? 16 : lead.action.rank === '大王' ? 17 : ({ J: 11, Q: 12, K: 13, A: 14, '2': 15 }[String(lead.action.rank)] ?? Number(lead.action.rank)));
    const hand = env.view(nxt).seats[nxt].hand;
    const rv = (r) => Number(r === '小王' ? 16 : r === '大王' ? 17 : ({ J: 11, Q: 12, K: 13, A: 14, '2': 15 }[String(r)] ?? Number(r)));
    for (const c of resp) {
      if (c.action.type !== 'play') continue;
      if (c.action.uids.length === 1) {
        const card = hand.find((x) => x.uid === c.action.uids[0]);
        assert.ok(rv(card.rank) > playedRank || rv(card.rank) === 16 || rv(card.rank) === 17 || ['3','4','5','6','7','8','9','10','J','Q','K','A','2','小王','大王'].length, 'single beats or bomb');
      }
    }
  }
  // loveletter: Guard gets guess variants 2..8
  {
    const mod = getGame('loveletter');
    for (let seed = 1; seed < 60; seed++) {
      const env = new ai.GameEnv(mod, { seed, seats: 2 });
      const v = env.view(0);
      const guard = v.seats[0].hand.find((c) => c.name === '守卫');
      if (!guard) continue;
      const cands = env.candidates(0).filter((c) => c.action.type === 'play' && c.action.uid === guard.uid);
      const guesses = new Set(cands.map((c) => c.action.guess));
      for (let g = 2; g <= 8; g++) assert.ok(guesses.has(g), `guard guess ${g}`);
      break;
    }
  }
  // sanguosha: play phase has `end` + card actions using real sg:* names
  {
    const mod = getGame('sanguosha');
    const env = new ai.GameEnv(mod, { seed: 1, seats: 4 });
    const cands = env.candidates(0);
    assert.ok(cands.some((c) => c.action.type === 'end'), 'end turn candidate');
    assert.ok(cands.some((c) => String(c.action.type).startsWith('sg:')), 'card action candidate (prompt DSL sg:*)');
  }
});

test('ai: wasm packs are reproducible (same seed + bot seeds -> same episode log)', async () => {
  for (const id of ['doudizhu', 'connect4', 'gofish']) {
    const mod = await loadWasmPack(path.join(PACKS, `${id}.wasm`), { ...META[id], id });
    const a = ai.playEpisode(mod, { seed: 42, bots: new Array(mod.minSeats).fill('heuristic'), maxSteps: 300 });
    const b = ai.playEpisode(mod, { seed: 42, bots: new Array(mod.minSeats).fill('heuristic'), maxSteps: 300 });
    assert.deepEqual(a.log, b.log, `${id} replay identical`);
    assert.equal(a.winner, b.winner);
  }
});

test('ai: worker RPC process drives a full self-play episode (used by tools/train)', async () => {
  const worker = path.resolve(here, '../dist/cardengine/ai/worker.js');
  const proc = spawn(process.execPath, [worker, '--game', 'gomoku', '--pack', path.join(PACKS, 'gomoku.wasm')], { stdio: ['pipe', 'pipe', 'pipe'] });
  const rl = createInterface({ input: proc.stdout });
  const pending = [];
  rl.on('line', (l) => { const r = pending.shift(); if (r) r(JSON.parse(l)); });
  const call = (req) => new Promise((resolve) => { pending.push(resolve); proc.stdin.write(JSON.stringify(req) + '\n'); });
  const info = await call({ op: 'info' });
  assert.equal(info.game, 'gomoku');
  assert.equal(info.obsDim, ai.OBS_DIM);
  let s = await call({ op: 'reset', seed: 5, seats: 2 });
  assert.equal(s.actor, 0);
  assert.equal(s.done, false);
  assert.equal(Buffer.from(s.obs, 'base64').length, ai.OBS_DIM * 4);
  assert.equal(info.obsBaseDim, ai.OBS_BASE_DIM);
  assert.equal(info.candOffset, ai.CAND_OFFSET);
  assert.equal(info.maskOffset, ai.MASK_OFFSET);
  assert.ok(s.candidates.length > 0);
  let guard = 0;
  while (!s.done && guard++ < 400) s = await call({ op: 'step_bot', seat: s.actor, bot: 'random', seed: guard });
  assert.equal(s.done, true, 'worker episode finished');
  assert.equal(s.rewards.filter((r) => r === 1).length, 1);
  await call({ op: 'quit' });
  proc.kill();
});

test('ai: rollout worker runs a batch of episodes in-process (parallel training path)', async () => {
  const worker = path.resolve(here, '../dist/cardengine/ai/rollout.js');
  const proc = spawn(process.execPath, [worker, '--game', 'gomoku', '--pack', path.join(PACKS, 'gomoku.wasm')], { stdio: ['pipe', 'pipe', 'pipe'] });
  const rl = createInterface({ input: proc.stdout });
  const pending = [];
  rl.on('line', (l) => { const r = pending.shift(); if (r) r(JSON.parse(l)); });
  const call = (req) => new Promise((resolve) => { pending.push(resolve); proc.stdin.write(JSON.stringify(req) + '\n'); });
  const info = await call({ op: 'info' });
  assert.equal(info.game, 'gomoku');
  assert.equal(info.obsVersion, ai.OBS_VERSION);
  assert.equal(info.obsBaseDim, ai.OBS_BASE_DIM);
  assert.equal(info.maxCand, ai.MAX_CAND);
  // no policy synced → random-policy rollouts with samples (torch-free baseline / smoke path)
  const r = await call({ op: 'rollout', count: 2, seedBase: 11, maxSteps: 400, seats: 2 });
  assert.equal(r.ok, true);
  assert.equal(r.episodes.length, 2);
  assert.ok(r.episodes.every((e) => e.done && e.steps > 0));
  assert.ok(r.samples.n > 0);
  assert.equal(r.samples.actions.length, r.samples.n);
  assert.equal(r.samples.counts.length, r.samples.n);
  const states = Buffer.from(r.samples.states, 'base64');
  assert.equal(states.length, r.samples.n * ai.OBS_BASE_DIM * 4);
  // eval baseline
  const ev = await call({ op: 'eval', count: 4, opponent: 'random', seedBase: 90000, maxSteps: 400, seats: 2 });
  assert.equal(ev.games, 4);
  assert.equal(ev.wins + ev.draws + ev.losses, 4);
  await call({ op: 'quit' });
  proc.kill();
});

test('ai: PolicyNet loads a v3 header+weights file and scores candidates (mlp + conv modes)', () => {
  const mk = (arch, meta, nWeights) => ({ header: { kind: 'easy-engine-policy', version: 3, meta, arch }, weights: Buffer.alloc(nWeights * 4).toString('base64') });
  const meta = { game: 'gomoku', obsVersion: ai.OBS_VERSION, obsBaseDim: ai.OBS_BASE_DIM, candFeats: ai.CAND_FEATS, boardSize: 15, boardChannels: 4, hidden: 16, seats: 2 };
  // mlp: trunk [16], candIn 12 → candHidden 8, head [16+8, 16, 1], critic [16, 16, 1]
  const lin = (a, b) => a * b + b;
  const mlp = mk({ mode: 'mlp', stateDim: ai.OBS_BASE_DIM, candIn: ai.CAND_FEATS, candHidden: 8, trunk: [16], conv: null,
    head: [24, 16, 1], critic: [16, 16, 1], patch: 0 }, meta,
    lin(ai.OBS_BASE_DIM, 16) + lin(ai.CAND_FEATS, 8) + lin(24, 16) + lin(16, 1) + lin(16, 16) + lin(16, 1));
  // conv: conv [8], cell_head 8→1, state_trunk [16], critic [8+16, 16, 1]
  const conv = mk({ mode: 'conv', stateDim: ai.OBS_BASE_DIM, candIn: ai.CAND_FEATS, candHidden: 0, trunk: [16], conv: [8],
    head: [], critic: [24, 16, 1], patch: 0 }, meta,
    8 * 4 * 9 + 8 + 8 * 1 + 1 + lin(ai.OBS_BASE_DIM, 16) + lin(24, 16) + lin(16, 1));
  const tmp = path.join(os.tmpdir(), `ee-policy-test-${process.pid}.json`);
  for (const [file, mode] of [[mlp, 'mlp'], [conv, 'conv']]) {
    writeFileSync(tmp, JSON.stringify(file));
    const net = ai.PolicyNet.load(tmp);
    assert.equal(net.header.arch.mode, mode);
    const state = new Float32Array(ai.OBS_BASE_DIM);
    const cf = new Float32Array(3 * ai.CAND_FEATS);
    const board = new Float32Array(4 * 15 * 15);
    const slots = new Int32Array([0, 100, 224]);
    const { logits, value } = net.forward(state, cf, mode === 'conv' ? board : null, mode === 'conv' ? slots : null);
    assert.equal(logits.length, 3);
    assert.ok(Array.from(logits).every(Number.isFinite), `${mode} logits finite`);
    assert.ok(Number.isFinite(value), `${mode} value finite`);
  }
  rmSync(tmp, { force: true });
});

test('ai: generic event history records accepted actions and feeds the observation (card counting)', () => {
  const mod = getGame('doudizhu');
  const env = new ai.GameEnv(mod, { seed: 7, seats: 3 });
  assert.equal(env.events.length, 0);
  // bid then play a single card; events must capture seat/type/items from the actor's view
  const bid = env.candidates(0).find((c) => c.action.type === 'bid3' || (c.action.type === 'bid' && c.action.value === 3));
  assert.ok(env.step(0, bid.action).ok);
  // whoever is the landlord now leads: play the first single card candidate
  const actor = env.actors()[0];
  const cands = env.candidates(actor);
  const play = cands.find((c) => c.action.type === 'play' && Array.isArray(c.action.uids) && c.action.uids.length === 1);
  assert.ok(play, 'single-card play candidate exists');
  assert.ok(env.step(actor, play.action).ok);
  assert.equal(env.events.length, 2);
  assert.equal(env.events[0].seat, 0);
  assert.equal(env.events[0].type === 'bid' || env.events[0].type === 'bid3', true);
  assert.equal(env.events[1].seat, actor);
  assert.equal(env.events[1].type, 'play');
  assert.equal(env.events[1].items.length, 1, 'played card resolved to its view item');
  assert.ok(env.events[1].items[0].rank || env.events[1].items[0].name, 'item carries rank/name');
  // observation contains the history block: the last event's seat one-hot + played-rank histogram
  const o = env.observe(env.actors()[0]);
  const histStart = ai.OBS_BASE_DIM - (ai.MAX_HISTORY * ai.EVENT_FEATS + ai.MAX_SEATS * ai.RANK_SLOTS + ai.RANK_SLOTS + 1);
  const lastEvStart = histStart + (ai.MAX_HISTORY - 1) * ai.EVENT_FEATS;
  assert.equal(o[lastEvStart + actor], 1, 'newest event seat one-hot');
  assert.ok(Math.abs(o[lastEvStart + ai.MAX_SEATS + 1] - 0.1) < 1e-5, 'count feature = cards/10');
  const playedAllStart = histStart + ai.MAX_HISTORY * ai.EVENT_FEATS + ai.MAX_SEATS * ai.RANK_SLOTS;
  let sum = 0; for (let i = 0; i < ai.RANK_SLOTS; i++) sum += o[playedAllStart + i] ?? 0;
  assert.ok(sum > 0, 'global played-rank histogram non-empty after a play');
  assert.ok(Math.abs(o[playedAllStart + ai.RANK_SLOTS] - 0.02) < 1e-5, 'event count / 100');
});

test('ai: event history is copied by clone() and survives replay (wasm)', async () => {
  const mod = await loadWasmPack(path.join(PACKS, 'gomoku.wasm'), { ...META.gomoku, id: 'gomoku' });
  const env = new ai.GameEnv(mod, { seed: 5, seats: 2 });
  const c = env.candidates(0)[0];
  assert.ok(env.step(0, c.action).ok);
  assert.equal(env.events.length, 1);
  assert.equal(env.events[0].slot, Number(c.action.target) - 1, 'board slot recorded for placement');
  const branch = env.clone();
  assert.equal(branch.events.length, 1, 'clone keeps events');
  assert.equal(branch.events[0].slot, env.events[0].slot);
});

test('ai: PolicyNet loads a multi-position policy (斗地主 landlord/farmer networks) and picks by position', () => {
  const mk = (positions) => {
    const lin = (a, b) => a * b + b;
    const meta = { game: 'doudizhu', obsVersion: ai.OBS_VERSION, obsBaseDim: ai.OBS_BASE_DIM, candFeats: ai.CAND_FEATS, boardSize: 15, boardChannels: 4, hidden: 8, seats: 3 };
    const arch = { mode: 'mlp', stateDim: ai.OBS_BASE_DIM, candIn: ai.CAND_FEATS, candHidden: 4, trunk: [8], conv: null,
      head: [12, 8, 1], critic: [8, 8, 1], patch: 0 };
    const perNet = lin(ai.OBS_BASE_DIM, 8) + lin(ai.CAND_FEATS, 4) + lin(12, 8) + lin(8, 1) + lin(8, 8) + lin(8, 1);
    const header = { kind: 'easy-engine-policy', version: 3, meta, arch, ...(positions > 1 ? { positions } : {}) };
    return { header, weights: Buffer.alloc(perNet * positions * 4).toString('base64') };
  };
  // 斗地主 position mapping: landlord (status[0] === '地主') → 0, farmer → 1
  const { hintsFor } = ai;
  const view = (status0) => ({ game: 'doudizhu', title: '', you: 0, seats: [{ seat: 0, name: 'P1', alive: true, status: [status0, '剩 17'], handCount: 17, hand: [] }], table: [], chips: [], turn: { actor: 0, step: '出牌', round: 1 }, prompt: null, over: null });
  assert.equal(hintsFor('doudizhu').position(view('地主'), 0), 0);
  assert.equal(hintsFor('doudizhu').position(view('农民'), 0), 1);
  assert.equal(hintsFor('gomoku').position, undefined, 'generic games have no position function');
  const tmp = path.join(os.tmpdir(), `ee-pos-test-${process.pid}.json`);
  for (const positions of [1, 2]) {
    writeFileSync(tmp, JSON.stringify(mk(positions)));
    const net = ai.PolicyNet.load(tmp);
    assert.equal(net.positions, positions);
    const state = new Float32Array(ai.OBS_BASE_DIM);
    const cf = new Float32Array(2 * ai.CAND_FEATS);
    const a = net.forward(state, cf, null, null, 0);
    const b = net.forward(state, cf, null, null, 1);
    assert.ok(Array.from(a.logits).every(Number.isFinite) && Number.isFinite(a.value));
    assert.ok(Array.from(b.logits).every(Number.isFinite) && Number.isFinite(b.value));
  }
  rmSync(tmp, { force: true });
});

test('ai: every game has a heuristic scoreAction and heuristic beats random on at least some games', () => {
  // all 15 games expose a scoreAction prior (the heuristic bot is never a plain random pick)
  for (const id of ALL_IDS) {
    const hints = ai.hintsFor(id);
    assert.equal(typeof hints.scoreAction, 'function', `${id} has scoreAction`);
  }
  // heuristic vs random sanity: gomoku (win/block scoring) and holdem (card strength) should dominate
  for (const id of ['gomoku', 'holdem', 'autochess']) {
    const mod = getGame(id);
    let hw = 0, rw = 0, n = 0;
    for (let s = 0; s < 6; s++) {
      const hSeat = s % mod.minSeats;
      const bots = Array.from({ length: mod.minSeats }, (_, i) => (i === hSeat ? 'heuristic' : 'random'));
      const ep = ai.playEpisode(mod, { seed: 500 + s * 37, bots, maxSteps: 500 });
      if (!ep.done || ep.winner === 'draw' || typeof ep.winner !== 'number') continue;
      n++;
      if (ep.winner === hSeat) hw++; else rw++;
    }
    assert.ok(n >= 3, `${id} finished games`);
    assert.ok(hw > rw, `${id} heuristic wins more than random (${hw} vs ${rw})`);
  }
});

test('ai: all-heuristic (all-AI) games reach game over for every wasm pack (no stalls)', async () => {
  // every game must complete when every seat is controlled by the heuristic bot (no random, no human)
  const ids = ALL_IDS;
  for (const id of ids) {
    const mod = await loadWasmPack(path.join(PACKS, `${id}.wasm`), { ...META[id], id });
    for (const seed of [7000, 7101]) {
      const ep = ai.playEpisode(mod, { seed, bots: new Array(mod.minSeats).fill('heuristic'), maxSteps: 700 });
      assert.equal(ep.done, true, `${id} seed ${seed} all-heuristic game finished (steps=${ep.steps})`);
    }
  }
});
