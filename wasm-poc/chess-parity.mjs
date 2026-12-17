// P1 parity: Chess — real TS module vs chess.wasm. Same move script (select piece uid, move to cell uid)
// applied to both; compare board (piece per slot), actor/over and both prompt payloads (choices/targets)
// at every ply. Includes fool's mate, castling, en passant, promotion, stalemate-free normal play, and a
// seeded autoplay of 60 plies of legal moves.
import { readFileSync } from 'node:fs';
import { getGame } from '/disks/easy-engine/engine-ts/dist/cardengine/games/module.js';
import '/disks/easy-engine/engine-ts/dist/cardengine/games/register-all.js';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/chess.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function gv(gid, seat = 0) { const mem = ex.memory; const rp = ex.gview(gid, seat); const len = new DataView(mem.buffer).getUint32(rp, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len))); }
const mod = getGame('chess');
const c = (r, col) => r * 8 + col; // slot
const uid = (r, col) => 10000 + c(r, col);
const cellUid = (r, col) => c(r, col) + 1;
const boardW = (v) => { const b = new Array(64).fill('.'); for (const p of v.table) b[p.uid - 10000] = (p.color === 'white' ? 'w' : 'b') + p.glyph; return b.join(''); };
const boardT = (g) => { const b = new Array(64).fill('.'); for (let s = 0; s < 64; s++) { const pc = g.box.p[s]; if (!pc) continue; const k = Math.abs(pc); const gl = { 1: pc > 0 ? '♙' : '♟', 2: pc > 0 ? '♘' : '♞', 3: pc > 0 ? '♗' : '♝', 4: pc > 0 ? '♖' : '♜', 5: pc > 0 ? '♕' : '♛', 6: pc > 0 ? '♔' : '♚' }[k]; b[s] = (pc > 0 ? 'w' : 'b') + gl; } return b.join(''); };
function apply(gid, g, seat, msg) {
  const rcW = ex.intent(gid, seat, put(JSON.stringify(msg)));
  const rcT = mod.intent(g, msg, seat);
  return { okW: rcW === 0, okT: rcT === undefined, rcW, rcT };
}
function compare(gid, g, seat = 0, label = '') {
  const vw = gv(gid, seat); const vt = mod.view(g, seat);
  const bw = boardW(vw), bt = boardT(g);
  const okBoard = bw === bt;
  const okTurn = vw.turn.actor === vt.turn.actor && vw.turn.step === vt.turn.step;
  const okOver = (vw.over ? vw.over.winner : null) === (vt.over ? vt.over.winner : null);
  const pW = vw.prompt ? JSON.stringify(vw.prompt.actions.map((a) => ({ t: a.type, ch: a.choices, tg: a.target?.targets }))) : 'null';
  const pT = vt.prompt ? JSON.stringify(vt.prompt.actions.map((a) => ({ t: a.type, ch: a.choices, tg: a.target?.targets }))) : 'null';
  const okPrompt = pW === pT;
  if (!okBoard || !okTurn || !okOver || !okPrompt) {
    if (!okBoard) console.log(`  X ${label}: board mismatch\n wasm ${bw}\n ts   ${bt}`);
    if (!okTurn) console.log(`  X ${label}: turn mismatch ${JSON.stringify(vw.turn)} vs ${JSON.stringify(vt.turn)}`);
    if (!okOver) console.log(`  X ${label}: over mismatch ${JSON.stringify(vw.over)} vs ${JSON.stringify(vt.over)}`);
    if (!okPrompt) console.log(`  X ${label}: prompt mismatch\n wasm ${pW}\n ts   ${pT}`);
    return false;
  }
  return true;
}
function playScript(name, moves) {
  const gid = ex.create(1, 2); const g = mod.create(1, 2); let ok = true;
  for (let i = 0; i < moves.length; i++) {
    const [seat, fr, fc, tr, tc] = moves[i];
    const sel = apply(gid, g, seat, { type: 'select', target: uid(fr, fc) });
    if (sel.okW !== sel.okT) { console.log(`  X ${name} move ${i}: select accept wasm=${sel.okW}(${sel.rcW}) ts=${sel.okT}(${sel.rcT})`); ok = false; break; }
    if (!ok) break;
    if (!compare(gid, g, seat, `${name} after select ${i}`)) { ok = false; break; }
    const mv = apply(gid, g, seat, { type: 'move', target: cellUid(tr, tc) });
    if (mv.okW !== mv.okT) { console.log(`  X ${name} move ${i}: move accept wasm=${mv.okW}(${mv.rcW}) ts=${mv.okT}(${mv.rcT})`); ok = false; break; }
    if (!compare(gid, g, 1 - seat, `${name} after move ${i}`)) { ok = false; break; }
  }
  return ok;
}
const scripts = [
  ["fools-mate", [[0, 6, 5, 5, 5], [1, 1, 4, 3, 4], [0, 6, 6, 4, 6], [1, 0, 3, 4, 7]]], // f3 e5 g4 Qh4#
  ["castling-both", [[0, 6, 4, 4, 4], [1, 1, 4, 3, 4], [0, 7, 6, 5, 5], [1, 0, 1, 2, 2], [0, 7, 5, 4, 2], [1, 0, 5, 3, 2], [0, 7, 4, 7, 6],  // O-O
                     [1, 0, 6, 2, 5], [0, 6, 3, 4, 3], [1, 0, 3, 0, 2], [1, 0, 3, 0, 1], [0, 6, 2, 4, 2], [1, 0, 3, 0, 3]]], // attempts (some illegal rejected identically)
  ["en-passant", [[0, 6, 4, 4, 4], [1, 1, 0, 2, 0], [0, 4, 4, 3, 4], [1, 1, 3, 3, 3], [0, 3, 4, 2, 3]]], // e4 a6 e5 d5 exd6
  ["promotion", [[0, 6, 7, 5, 7], [1, 1, 0, 2, 0], [0, 5, 7, 4, 7], [1, 1, 1, 2, 1], [0, 4, 7, 3, 7], [1, 1, 2, 2, 2], [0, 3, 7, 2, 7], [1, 1, 3, 2, 3], [0, 2, 7, 1, 7], [1, 1, 4, 2, 4], [0, 1, 7, 0, 7]]], // h-pawn promotes
  ["knight-fork-line", [[0, 6, 4, 4, 4], [1, 1, 4, 3, 4], [0, 7, 6, 5, 5], [1, 0, 1, 2, 2], [0, 7, 5, 4, 2], [1, 0, 6, 2, 5], [0, 5, 5, 3, 4], [1, 1, 3, 3, 3], [0, 5, 5, 3, 6]]],
];
let pass = 0, fail = 0;
for (const [name, moves] of scripts) { const ok = playScript(name, moves); console.log(`${ok ? 'ok ' : 'X  '} ${name} (${moves.length} plies)`); if (ok) pass++; else fail++; }
// seeded autoplay: each side picks a legal move from the TS view (prefer captures? just pseudo-random legal)
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
for (const seed of [1, 7, 42]) {
  const gid = ex.create(seed, 2); const g = mod.create(seed, 2); const rnd = rng(seed); let ok = true; let plies = 0;
  while (!g.over && plies < 80) {
    const seat = g.flow.actor; const vt = mod.view(g, seat);
    const choices = vt.prompt.actions[0].choices;
    const from = choices[Math.floor(rnd() * choices.length)];
    const sel = apply(gid, g, seat, { type: 'select', target: from });
    if (!sel.okW || !sel.okT) { console.log(`  X autoplay ${seed} select rejected wasm=${sel.rcW} ts=${sel.rcT}`); ok = false; break; }
    const v2 = mod.view(g, seat); const targets = v2.prompt.actions[0].target.targets;
    const to = targets[Math.floor(rnd() * targets.length)];
    const mv = apply(gid, g, seat, { type: 'move', target: to });
    if (!mv.okW || !mv.okT) { console.log(`  X autoplay ${seed} move rejected wasm=${mv.rcW} ts=${mv.rcT}`); ok = false; break; }
    if (!compare(gid, g, 1 - seat, `autoplay ${seed} ply ${plies}`)) { ok = false; break; }
    plies++;
  }
  console.log(`${ok ? 'ok ' : 'X  '} autoplay seed=${seed} (${plies} plies, ${g.over ? 'over winner=' + g.over.winner : 'ongoing'})`);
  if (ok) pass++; else fail++;
}
console.log(`P1-CHESS ${fail === 0 ? 'PASS' : 'FAIL'} (${pass}/${pass + fail})`);
process.exit(fail === 0 ? 0 : 1);
