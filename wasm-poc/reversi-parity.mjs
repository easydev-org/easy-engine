// P1 parity: Reversi — real TS module vs reversi.wasm driven by the same move script; compare board,
// actor, over and legal targets at every step.
import { readFileSync } from 'node:fs';
import { getGame } from '/disks/easy-engine/engine-ts/dist/cardengine/games/module.js';
import '/disks/easy-engine/engine-ts/dist/cardengine/games/register-all.js';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/reversi.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function gv(gid, seat = 0) { const mem = ex.memory; const rp = ex.gview(gid, seat); const len = new DataView(mem.buffer).getUint32(rp, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len))); }
const mod = getGame('reversi');
const boardOf = (b) => b.map((v) => (v === 1 ? 'B' : v === 2 ? 'W' : '.')).join('');
const wasmBoard = (v) => { const b = new Array(64).fill(0); for (const p of v.table) b[p.uid - 10000] = p.color === 'black' ? 1 : 2; return boardOf(b); };
function playScript(script) {
  const gid = ex.create(1, 2); const g = mod.create(1, 2);
  let ok = true;
  for (let i = 0; i < script.length; i++) {
    const [seat, uid] = script[i];
    const rcW = ex.intent(gid, seat, put(JSON.stringify({ type: 'place', target: uid })));
    const rcT = mod.intent(g, { type: 'place', target: uid }, seat);
    if ((rcW === 0) !== (rcT === undefined)) { console.log(`  X step ${i}: accept wasm=${rcW} ts=${rcT}`); ok = false; break; }
    for (const s of [0, 1]) {
      const vw = gv(gid, s); const vt = mod.view(g, s);
      if (wasmBoard(vw) !== boardOf(g.box.b) || vw.turn.actor !== vt.turn.actor || (vw.over ? vw.over.winner : null) !== (vt.over ? vt.over.winner : null)) {
        console.log(`  X step ${i} seat ${s}: board mismatch\n wasm ${wasmBoard(vw)} turn=${vw.turn.actor}\n ts   ${boardOf(g.box.b)} turn=${vt.turn.actor}`); ok = false; break;
      }
      const tw = vw.prompt ? JSON.stringify(vw.prompt.actions[0].target.targets) : 'null';
      const tt = vt.prompt ? JSON.stringify(vt.prompt.actions[0].target.targets) : 'null';
      if (tw !== tt) { console.log(`  X step ${i} seat ${s}: targets differ ${tw} vs ${tt}`); ok = false; break; }
    }
    if (!ok) break;
  }
  return ok;
}
// Standard opening line for Reversi (Black first): valid moves on 8x8; uid = slot+1.
const cell = (r, c) => r * 8 + c + 1;
const openings = [
  [ // main diagonal opening
    [0, cell(2, 3)], [1, cell(2, 2)], [0, cell(2, 1)], [1, cell(3, 2)], [0, cell(1, 2)], [1, cell(4, 2)], [0, cell(5, 2)], [1, cell(2, 4)],
    [0, cell(2, 0)], [1, cell(2, 5)], [0, cell(1, 1)], [1, cell(0, 0)],
  ],
  [ // parallel opening
    [0, cell(2, 3)], [1, cell(2, 2)], [0, cell(2, 1)], [1, cell(1, 1)], [0, cell(3, 1)], [1, cell(4, 1)], [0, cell(5, 1)], [1, cell(2, 4)],
    [0, cell(2, 5)], [1, cell(3, 5)], [0, cell(4, 5)], [1, cell(5, 5)],
  ],
];
let pass = 0, fail = 0;
for (let i = 0; i < openings.length; i++) {
  const ok = playScript(openings[i]);
  console.log(`${ok ? 'ok ' : 'X  '} opening ${i + 1} (${openings[i].length} plies)`);
  if (ok) pass++; else fail++;
}
// full auto-play to the end: pick the first legal move each turn (with pass handling) until game over,
// comparing views after every move.
{
  const gid = ex.create(1, 2); const g = mod.create(1, 2); let ok = true; let moves = 0; let passes = 0;
  while (!g.over && moves < 200) {
    const v = mod.view(g, g.flow.actor);
    const targets = v.prompt ? v.prompt.actions[0].target.targets : [];
    if (!targets.length) { // no move for actor: Reversi TS passes inside intent; if both pass it is over
      if (passes > 1 || g.over) break;
      // force a pass by detecting: TS intent only changes state when a legal move; emulate pass by switching actor via legal test
      passes++;
      // In TS the pass is handled automatically on the previous move; if we are here with no targets and not over, game is stuck -> break
      break;
    }
    const uid = targets[0];
    const seat = g.flow.actor;
    const rcW = ex.intent(gid, seat, put(JSON.stringify({ type: 'place', target: uid })));
    const rcT = mod.intent(g, { type: 'place', target: uid }, seat);
    if ((rcW === 0) !== (rcT === undefined)) { console.log(`  X autoplay move ${moves}: accept wasm=${rcW} ts=${rcT}`); ok = false; break; }
    for (const s of [0, 1]) {
      const vw = gv(gid, s); const vt = mod.view(g, s);
      if (wasmBoard(vw) !== boardOf(g.box.b) || vw.turn.actor !== vt.turn.actor || (vw.over ? vw.over.winner : null) !== (vt.over ? vt.over.winner : null)) { console.log(`  X autoplay move ${moves}: mismatch`); ok = false; break; }
    }
    if (!ok) break;
    moves++;
    if (g.over) { const vw = gv(gid, 0); if ((vw.over ? vw.over.winner : null) !== (g.over.winner)) { console.log('  X final over mismatch'); ok = false; } break; }
  }
  console.log(`${ok ? 'ok ' : 'X  '} autoplay ${moves} moves to ${g.over ? 'game over (winner ' + g.over.winner + ')' : 'pass state'}`);
  if (ok) pass++; else fail++;
}
console.log(`P1-REVERSI ${fail === 0 ? 'PASS' : 'FAIL'} (${pass}/${pass + fail})`);
process.exit(fail === 0 ? 0 : 1);
