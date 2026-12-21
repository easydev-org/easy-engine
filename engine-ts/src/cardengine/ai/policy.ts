// TRAINED POLICY INFERENCE (zero-dependency) — runs a policy checkpoint exported by
// `tools/train/export_policy.py` in the compact binary format:
//   magic "EEPN" | u32 LE header length | UTF-8 JSON arch header | float32 LE weights (row-major)
//
// Two network modes, matching `tools/train/model.py`:
//   · mode 'mlp'  (cards / text games): MLP trunk over state features + per-candidate encoder + pointer head.
//   · mode 'conv' (grid boards): 3×3 conv trunk over the 4 board planes → 1×1 conv gives a logit per cell;
//     candidate logits are the cell logits at the candidates' board slots (AlphaZero-style). The value head
//     uses global-average-pooled conv features + a small state trunk.
// All hidden layers use ReLU; final layers are linear. A policy is a `Bot` for playEpisode / evaluateMatch /
// rollout workers / (later) server room bot seats.
import { readFileSync } from 'node:fs';
import type { GameEnv } from './env.js';
import type { Bot } from './bots.js';
import type { Candidate } from './actions.js';
import type { PlayerId } from '../core.js';
import type { GameView } from '../games/module.js';
import { observe, boardObserve, CAND_FEATS, OBS_BASE_DIM, OBS_VERSION, BOARD_SIZE, BOARD_CHANNELS, candidateSlot } from './observation.js';
import { rng } from './bots.js';

export interface PolicyArch {
  mode: 'mlp' | 'conv';
  stateDim: number;
  candIn: number;
  candHidden: number;
  trunk: number[];
  conv: number[] | null;        // conv channel widths (3×3 conv+ReLU stack), e.g. [32,32]
  head: number[];               // mlp: [h+candHidden, ...hidden, 1]
  critic: number[];             // [in, ...hidden, 1]
  patch: number;                // 0 (unused in v3 board mode)
}
export interface PolicyHeader {
  kind: 'easy-engine-policy';
  version: 3;
  meta: { game: string; obsVersion: number; obsBaseDim: number; candFeats: number; boardSize: number; boardChannels: number; hidden: number; seats: number };
  arch: PolicyArch;
}

type Mat = { w: Float32Array; b: Float32Array; out: number; in: number };
type Conv = { w: Float32Array; b: Float32Array; cin: number; cout: number };

function relu(x: Float32Array): Float32Array { for (let i = 0; i < x.length; i++) if (x[i]! < 0) x[i] = 0; return x; }
function linear(m: Mat, x: Float32Array, out?: Float32Array): Float32Array {
  const o = out ?? new Float32Array(m.out);
  const w = m.w;
  for (let i = 0; i < m.out; i++) {
    let s = m.b[i]!; const off = i * m.in;
    for (let j = 0; j < m.in; j++) s += w[off + j]! * x[j]!;
    o[i] = s;
  }
  return o;
}

export class PolicyNet {
  readonly header: PolicyHeader;
  private trunk: Mat[] = [];
  private conv: Conv[] = [];
  private cellHead: Mat | null = null;       // conv mode: 1×1 conv → [1, cout, 1, 1] as a mat [cout → 1]
  private stateTrunk: Mat[] = [];            // conv mode: state → hidden
  private poolFc: Mat | null = null;         // conv mode: [convLast + hidden] → hidden
  private cand: Mat | null = null;           // mlp mode
  private head: Mat[] = [];
  private critic: Mat[] = [];

  constructor(header: PolicyHeader, weights: Float32Array) {
    if (header.kind !== 'easy-engine-policy' || header.version !== 3) throw new Error('unsupported policy header');
    if (header.meta.obsVersion !== OBS_VERSION) throw new Error(`policy obsVersion ${header.meta.obsVersion} != ${OBS_VERSION}`);
    this.header = header;
    const a = header.arch;
    let p = 0;
    const takeMat = (out: number, inp: number): Mat => {
      const n = out * inp; const w = weights.subarray(p, p + n); p += n;
      const b = weights.subarray(p, p + out); p += out;
      return { w, b, out, in: inp };
    };
    if (a.mode === 'conv' && a.conv) {
      let cin = header.meta.boardChannels;
      for (const cout of a.conv) {
        const n = cout * cin * 9; const w = weights.subarray(p, p + n); p += n;
        const b = weights.subarray(p, p + cout); p += cout;
        this.conv.push({ w, b, cin, cout });
        cin = cout;
      }
      this.cellHead = takeMat(1, cin);
      { let prev = a.stateDim; for (const h of a.trunk) { this.stateTrunk.push(takeMat(h, prev)); prev = h; } }
      // critic[0] is the pooling layer (pool_in -> hidden); the remaining layers form the critic MLP
      this.poolFc = takeMat(a.critic[1]!, a.critic[0]!);
      for (let i = 1; i + 1 < a.critic.length; i++) this.critic.push(takeMat(a.critic[i + 1]!, a.critic[i]!));
    } else {
      { let prev = a.stateDim; for (const h of a.trunk) { this.trunk.push(takeMat(h, prev)); prev = h; } }
      this.cand = takeMat(a.candHidden, a.candIn);
      for (let i = 0; i + 1 < a.head.length; i++) this.head.push(takeMat(a.head[i + 1]!, a.head[i]!));
      for (let i = 0; i + 1 < a.critic.length; i++) this.critic.push(takeMat(a.critic[i + 1]!, a.critic[i]!));
    }
  }

  static load(path: string): PolicyNet {
    const buf = readFileSync(path);
    if (buf.length >= 4 && buf[0] === 0x45 && buf[1] === 0x45 && buf[2] === 0x50 && buf[3] === 0x4e) {
      const hlen = buf.readUInt32LE(4);
      const header = JSON.parse(buf.subarray(8, 8 + hlen).toString('utf8')) as PolicyHeader;
      const start = 8 + hlen;
      const n = (buf.length - start) >> 2;
      const weights = new Float32Array(n);
      for (let i = 0; i < n; i++) weights[i] = buf.readFloatLE(start + i * 4);
      return new PolicyNet(header, weights);
    }
    const j = JSON.parse(buf.toString('utf8')) as { header: PolicyHeader; weights: string };
    const raw = Buffer.from(j.weights, 'base64');
    const weights = new Float32Array(raw.length >> 2);
    for (let i = 0; i < weights.length; i++) weights[i] = raw.readFloatLE(i * 4);
    return new PolicyNet(j.header, weights);
  }

  private mlpForward(state: Float32Array, candFeats: Float32Array): { logits: Float32Array; value: number } {
    const a = this.header.arch;
    let h = state;
    for (const m of this.trunk) h = relu(linear(m, h));
    let v = h;
    for (let i = 0; i + 1 < this.critic.length; i++) v = relu(linear(this.critic[i]!, v));
    const value = linear(this.critic[this.critic.length - 1]!, v)[0]!;
    const K = Math.floor(candFeats.length / CAND_FEATS);
    const logits = new Float32Array(K);
    const joint = new Float32Array(h.length + a.candHidden);
    joint.set(h, 0);
    for (let i = 0; i < K; i++) {
      const cf = candFeats.subarray(i * CAND_FEATS, (i + 1) * CAND_FEATS);
      const e = relu(linear(this.cand!, cf));
      joint.set(e, h.length);
      let z: Float32Array = joint;
      for (const m of this.head) z = relu(linear(m, z));
      logits[i] = z[0]!;
    }
    return { logits, value };
  }

  private convForward(state: Float32Array, board: Float32Array, slots: Int32Array): { logits: Float32Array; value: number } {
    const S = this.header.meta.boardSize, C = this.header.meta.boardChannels;
    let cur = board; let cc = C;
    for (const cv of this.conv) {
      const out = new Float32Array(cv.cout * S * S);
      for (let oc = 0; oc < cv.cout; oc++) {
        const wBase = oc * cv.cin * 9;
        for (let r = 0; r < S; r++) for (let c = 0; c < S; c++) {
          let s = cv.b[oc]!;
          for (let ic = 0; ic < cv.cin; ic++) {
            const inBase = ic * S * S, wc = wBase + ic * 9;
            for (let dr = -1; dr <= 1; dr++) {
              const rr = r + dr; if (rr < 0 || rr >= S) continue;
              for (let dc = -1; dc <= 1; dc++) {
                const c2 = c + dc; if (c2 < 0 || c2 >= S) continue;
                s += cv.w[wc + (dr + 1) * 3 + (dc + 1)]! * cur[inBase + rr * S + c2]!;
              }
            }
          }
          out[oc * S * S + r * S + c] = s > 0 ? s : 0;
        }
      }
      cur = out; cc = cv.cout;
    }
    // 1×1 conv cell logits
    const cells = new Float32Array(S * S);
    for (let idx = 0; idx < S * S; idx++) {
      let s = this.cellHead!.b[0]!;
      for (let ch = 0; ch < cc; ch++) s += this.cellHead!.w[ch]! * cur[ch * S * S + idx]!;
      cells[idx] = s;
    }
    // value: mean-pool conv features + state trunk
    const pooled = new Float32Array(cc);
    for (let ch = 0; ch < cc; ch++) { let sum = 0; const off = ch * S * S; for (let i = 0; i < S * S; i++) sum += cur[off + i]!; pooled[ch] = sum / (S * S); }
    let hs = state;
    for (const m of this.stateTrunk) hs = relu(linear(m, hs));
    const cat = new Float32Array(cc + hs.length); cat.set(pooled, 0); cat.set(hs, cc);
    let v = relu(linear(this.poolFc!, cat));
    for (let i = 0; i + 1 < this.critic.length; i++) v = relu(linear(this.critic[i]!, v));
    const value = linear(this.critic[this.critic.length - 1]!, v)[0]!;
    const K = slots.length;
    const logits = new Float32Array(K);
    for (let i = 0; i < K; i++) { const sl = slots[i]!; logits[i] = sl >= 0 && sl < S * S ? cells[sl]! : 0; }
    return { logits, value };
  }

  /** Forward pass for one decision. `slots` is only needed for conv (board) mode. */
  forward(state: Float32Array, candFeats: Float32Array, board: Float32Array | null, slots: Int32Array | null): { logits: Float32Array; value: number } {
    if (this.header.arch.mode === 'conv') {
      if (!board || !slots) throw new Error('conv policy needs board planes + candidate slots');
      return this.convForward(state, board, slots);
    }
    return this.mlpForward(state, candFeats);
  }

  /** Greedy/sampled candidate index for an env + seat (also returns logp/value/logits). */
  chooseIndex(env: GameEnv, seat: PlayerId, opts: PolicyOptions = {}): { index: number; cands: Candidate[]; logp: number; value: number; logits: Float32Array } {
    const cands = env.candidates(seat);
    if (!cands.length) return { index: -1, cands, logp: 0, value: 0, logits: new Float32Array(0) };
    const view = env.view(seat);
    const o = observe(view, cands, env.events);
    const K = Math.min(cands.length, Math.floor((o.length - OBS_BASE_DIM) / CAND_FEATS));
    const state = o.subarray(0, OBS_BASE_DIM);
    const cf = o.subarray(OBS_BASE_DIM, OBS_BASE_DIM + K * CAND_FEATS);
    const conv = this.header.arch.mode === 'conv';
    const board = conv ? boardObserve(view, cands).data : null;
    const slots = conv ? slotsOf(cands) : null;
    const { logits, value } = this.forward(state, cf, board, slots);
    return { ...pickFromLogits(logits, opts), cands, value, logits };
  }
}

/** Board slot per candidate (or -1) — board mode gathers cell logits with these. */
export function slotsOf(cands: Candidate[]): Int32Array {
  const s = new Int32Array(cands.length);
  for (let i = 0; i < cands.length; i++) s[i] = candidateSlot(cands[i]!.action) ?? -1;
  return s;
}

/** Pick a candidate index from logits (greedy or categorical sample) + its log-probability. */
export function pickFromLogits(logits: Float32Array, opts: PolicyOptions = {}): { index: number; logp: number } {
  let max = -Infinity; for (let i = 0; i < logits.length; i++) if (logits[i]! > max) max = logits[i]!;
  let sum = 0; const p = new Float32Array(logits.length);
  for (let i = 0; i < logits.length; i++) { p[i] = Math.exp(logits[i]! - max); sum += p[i]!; }
  let index = 0;
  if (opts.sample) {
    const r = rng((opts.seed ?? 1) >>> 0);
    let t = r() * sum;
    for (let i = 0; i < logits.length; i++) { t -= p[i]!; if (t <= 0) { index = i; break; } }
  } else {
    for (let i = 1; i < logits.length; i++) if (logits[i]! > logits[index]!) index = i;
  }
  const logp = logits[index]! - max - Math.log(sum);
  return { index, logp };
}

export interface PolicyOptions {
  sample?: boolean;
  seed?: number;
}

/** Wrap a PolicyNet as a Bot (usable in playEpisode / evaluateMatch / rooms / rollout workers). */
export function policyBot(net: PolicyNet, opts: PolicyOptions = {}): Bot {
  return {
    id: 'policy', name: '策略',
    choose(env, seat) {
      const { index, cands } = net.chooseIndex(env, seat, opts);
      return index >= 0 ? cands[index] : undefined;
    },
  };
}
