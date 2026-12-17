// P1 parity: Gomoku. Drive the REAL TS module and gomoku.wasm with the same script; compare every step
// (page state: stones per slot+owner, actor, over) — proves the same rules run from a single .wasm.
import { readFileSync } from 'node:fs';
import { getGame } from '/disks/easy-engine/engine-ts/dist/cardengine/games/module.js';
import '/disks/easy-engine/engine-ts/dist/cardengine/games/register-all.js';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/gomoku.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function gv(gid, seat = 0) { const mem = ex.memory; const rp = ex.gview(gid, seat); const len = new DataView(mem.buffer).getUint32(rp, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len))); }
const mod = getGame('gomoku');
if (!mod) { console.error('gomoku TS module not registered'); process.exit(1); }
const SIZE = 15;
const cell = (r, c) => r * SIZE + c + 1; // uid
function boardOfTS(g) {
  const m = new Map();
  for (const id of g.shared.board.items) { const e = g.entities.get(id); m.set(e.slot, e.owner); }
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([s, o]) => `${s}:${o}`).join(',');
}
function boardOfWasm(v) {
  const out = [];
  for (const p of v.table) { const slot = p.uid - 10000; out.push([slot, p.color === 'black' ? 0 : 1]); }
  return out.sort((a, b) => a[0] - b[0]).map(([s, o]) => `${s}:${o}`).join(',');
}
const scripts = [
  // horizontal black 5
  { name: 'horizontal', seats: 2, moves: [[0, 7, 3], [1, 8, 3], [0, 7, 4], [1, 8, 4], [0, 7, 5], [1, 8, 5], [0, 7, 6], [1, 8, 6], [0, 7, 7]] },
  // vertical white 5
  { name: 'vertical', seats: 2, moves: [[0, 0, 0], [1, 3, 5], [0, 1, 0], [1, 4, 5], [0, 2, 0], [1, 5, 5], [0, 0, 2], [1, 6, 5], [0, 0, 3], [1, 7, 5]] },
  // diagonal down-right black 5
  { name: 'diag', seats: 2, moves: [[0, 2, 2], [1, 0, 5], [0, 3, 3], [1, 0, 6], [0, 4, 4], [1, 0, 7], [0, 5, 5], [1, 0, 8], [0, 6, 6]] },
  // anti-diagonal white 5
  { name: 'antidiag', seats: 2, moves: [[0, 0, 0], [1, 9, 5], [0, 0, 1], [1, 8, 6], [0, 0, 2], [1, 7, 7], [0, 0, 3], [1, 6, 8], [0, 0, 4], [1, 5, 9]] },
  // occupied + wrong turn rejection paths then normal end
  { name: 'rejects', seats: 2, moves: [[0, 7, 7], [1, 7, 7], [1, 0, 0], [0, 0, 0], [0, 1, 1], [1, 1, 1]] },
];
let pass = 0, fail = 0;
for (const sc of scripts) {
  const gid = ex.create(1, sc.seats);
  const g = mod.create(1, sc.seats);
  let ok = true; let seat = 0;
  for (let i = 0; i < sc.moves.length; i++) {
    const [s, r, c] = sc.moves[i];
    const rcW = ex.intent(gid, s, put(JSON.stringify({ type: 'place', target: cell(r, c) })));
    const rcT = mod.intent(g, { type: 'place', target: cell(r, c) }, s);
    const wOk = rcW === 0, tOk = rcT === undefined;
    if (wOk !== tOk) { console.log(`  X ${sc.name} step ${i}: accept mismatch wasm=${rcW} ts=${rcT}`); ok = false; }
    // compare views (seat 0)
    const vw = gv(gid, 0); const vt = mod.view(g, 0);
    const bw = boardOfWasm(vw); const bt = boardOfTS(g);
    const turnW = vw.turn.actor; const turnT = vt.turn.actor;
    const overW = vw.over ? vw.over.winner : null; const overT = vt.over ? vt.over.winner : null;
    if (bw !== bt || turnW !== turnT || overW !== overT) { console.log(`  X ${sc.name} step ${i}: wasm board=${bw} turn=${turnW} over=${overW} | ts board=${bt} turn=${turnT} over=${overT}`); ok = false; }
    // legal targets (only when it is seat 0's turn)
    const wTargets = vw.prompt ? JSON.stringify(vw.prompt.actions[0].target.targets) : 'null';
    const tTargets = vt.prompt ? JSON.stringify(vt.prompt.actions[0].target.targets) : 'null';
    if (wTargets !== tTargets) { console.log(`  X ${sc.name} step ${i}: targets differ (wasm ${wTargets.slice(0, 60)} vs ts ${tTargets.slice(0, 60)})`); ok = false; }
  }
  console.log(`${ok ? 'ok ' : 'X  '} ${sc.name}: ${sc.moves.length} moves`);
  if (ok) pass++; else fail++;
}
// cells view parity: 225 cells with same uid/slot/row/col and occupied flags
{
  const gid = ex.create(1, 2);
  ex.intent(gid, 0, put(JSON.stringify({ type: 'place', target: cell(3, 4) })));
  const vw = gv(gid, 0);
  const g = mod.create(1, 2); mod.intent(g, { type: 'place', target: cell(3, 4) }, 0);
  const vt = mod.view(g, 0);
  const same = vw.cells.length === 225 && vt.cells.length === 225 && JSON.stringify(vw.cells) === JSON.stringify(vt.cells);
  console.log(`${same ? 'ok ' : 'X  '} cells parity (225 cells, empty slot present, occupied flagged)`);
  if (same) pass++; else fail++;
}
console.log(`P1-GOMOKU ${fail === 0 ? 'PASS' : 'FAIL'} (${pass}/${pass + fail})`);
process.exit(fail === 0 ? 0 : 1);
