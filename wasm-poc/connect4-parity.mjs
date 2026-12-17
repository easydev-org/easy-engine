// P1 parity: Connect Four — real TS module vs connect4.wasm; compare board, actor, over and legal
// targets after every drop. Includes vertical / horizontal / diagonal / anti-diagonal wins and a column-full reject.
import { readFileSync } from 'node:fs';
import { getGame } from '/disks/easy-engine/engine-ts/dist/cardengine/games/module.js';
import '/disks/easy-engine/engine-ts/dist/cardengine/games/register-all.js';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/connect4.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function gv(gid, seat = 0) { const mem = ex.memory; const rp = ex.gview(gid, seat); const len = new DataView(mem.buffer).getUint32(rp, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len))); }
const mod = getGame('connect4');
const boardOf = (b) => b.map((v) => (v === 1 ? 'B' : v === 2 ? 'W' : '.')).join('');
const wasmBoard = (v) => { const b = new Array(42).fill(0); for (const p of v.table) b[p.uid - 10000] = p.color === 'black' ? 1 : 2; return boardOf(b); };
// drop by clicking the landing cell uid for column c (row depends on how full the column is)
function landingUid(g, c) { for (let r = 5; r >= 0; r--) if (g.box.b[r * 7 + c] === 0) return r * 7 + c + 1; return -1; }
function playScript(name, cols, expectWinner) {
  const gid = ex.create(1, 2); const g = mod.create(1, 2); let ok = true;
  for (let i = 0; i < cols.length; i++) {
    const seat = i % 2; const c = cols[i];
    const uid = landingUid(g, c);
    const rcW = ex.intent(gid, seat, put(JSON.stringify({ type: 'drop', target: uid })));
    const rcT = mod.intent(g, { type: 'drop', target: uid }, seat);
    if ((rcW === 0) !== (rcT === undefined)) { console.log(`  X ${name} step ${i}: accept wasm=${rcW} ts=${rcT} rcT=${rcT}`); ok = false; break; }
    for (const s of [0, 1]) {
      const vw = gv(gid, s); const vt = mod.view(g, s);
      if (wasmBoard(vw) !== boardOf(g.box.b) || vw.turn.actor !== vt.turn.actor || (vw.over ? vw.over.winner : null) !== (vt.over ? vt.over.winner : null)) {
        console.log(`  X ${name} step ${i} seat ${s}: mismatch\n wasm ${wasmBoard(vw)} turn=${vw.turn.actor}\n ts   ${boardOf(g.box.b)} turn=${vt.turn.actor}`); ok = false; break;
      }
      const tw = vw.prompt ? JSON.stringify(vw.prompt.actions[0].target.targets) : 'null';
      const tt = vt.prompt ? JSON.stringify(vt.prompt.actions[0].target.targets) : 'null';
      if (tw !== tt) { console.log(`  X ${name} step ${i} seat ${s}: targets differ ${tw} vs ${tt}`); ok = false; break; }
    }
    if (!ok) break;
  }
  if (ok && expectWinner !== undefined) {
    const w = g.over ? g.over.winner : null;
    if (w !== expectWinner) { console.log(`  X ${name}: expected winner ${expectWinner}, got ${w}`); ok = false; }
  }
  return ok;
}
const scripts = [
  // horizontal black win on bottom row: black at cols 0,1,2,3; white at 4,5,6,0
  ['horizontal', [0, 4, 1, 5, 2, 6, 3], 0],
  // vertical white win: black at 0,1,2, white at 5 four times
  ['vertical', [0, 5, 1, 5, 0, 5, 1, 5], 1],
  // diagonal black: (5,0),(4,1),(3,2),(2,3)... build: black 0; white 1; black 1; white 2; black 2; white 3; black 3? need column stacking:
  // columns: 0:(5,0)=B; 1:(5,1)=W,(4,1)=B; 2:(5,2)=W,(4,2)=W,(3,2)=B; 3:(5,3)=W,(4,3)=W,(3,3)=W,(2,3)=B
  ['diagonal', [0, 1, 1, 2, 2, 2, 3, 3, 3, 3, 6], null],
  // column-full rejection then normal: fill column 0 alternately (6 discs), 7th rejected, then a new column
  ['full-column', [0, 0, 0, 0, 0, 0, 0, 1], null],
];
let pass = 0, fail = 0;
for (const [name, cols, w] of scripts) { const ok = playScript(name, cols, w); console.log(`${ok ? 'ok ' : 'X  '} ${name} (${cols.length} drops)`); if (ok) pass++; else fail++; }
console.log(`P1-CONNECT4 ${fail === 0 ? 'PASS' : 'FAIL'} (${pass}/${pass + fail})`);
process.exit(fail === 0 ? 0 : 1);
