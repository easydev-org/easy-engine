// P1 parity: Go Fish — drive the REAL TS module and the wasm with the same asks; compare seat hand counts.
// (The TS module is the authority the wasm must match; we follow the wasm's actor to stay in lockstep.)
import { readFileSync } from 'node:fs';
import { getGame } from '/disks/easy-engine/engine-ts/dist/cardengine/games/module.js';
import '/disks/easy-engine/engine-ts/dist/cardengine/games/register-all.js';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/gofish.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function gv(gid) { const mem = ex.memory; const rp = ex.gview(gid, 0); const len = new DataView(mem.buffer).getUint32(rp, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len))); }
const NAMES = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];

let pass = 0, fail = 0;
for (const [seed, seats, script] of [
  [1, 2, ['A:1','2:1','3:1']],
  [7, 3, ['A:1','K:2','5:1','7:2']],
  [5, 2, ['Q:1','J:1']],
]) {
  const mod = getGame('gofish'); const g = mod.create(seed, seats);
  const gid = ex.create(seed, seats);
  for (const step of script) {
    const [rankName, tgt] = step.split(':'); const rank = NAMES.indexOf(rankName); const target = Number(tgt);
    const seat = mod.view(g, 0).turn.actor; // follow TS authority
    if (seat == null) break;
    mod.intent(g, { type: 'ask', rank: rankName, target }, seat);
    ex.intent(gid, seat, put(JSON.stringify({ type: 'ask', rank, target })));
  }
  const w = gv(gid).seats.map((s) => s.handCount);
  const t = g.players.map((p) => mod.view(g, p.id).seats[p.id].handCount);
  const ok = JSON.stringify(w) === JSON.stringify(t);
  console.log(`${ok ? 'ok ' : 'X  '} seed=${seed} seats=${seats} | wasm=${JSON.stringify(w)} ts=${JSON.stringify(t)}`);
  if (ok) pass++; else fail++;
}
console.log(fail === 0 ? `P1-GOFISH PASS (${pass}/${pass + fail})` : `P1-GOFISH FAIL (${fail})`);
process.exit(fail === 0 ? 0 : 1);
