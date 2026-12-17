// P1 parity: Hold'em FULL ROUND — drive the REAL TS holdem module and holdem.wasm in lockstep; compare hole
// card uids (proves identical shuffle/deal), chips, pot, fold flags, street, contribution, and final winner
// + chip totals (proves side-pot distribution and showdown ordering).
import { readFileSync } from 'node:fs';
import { getGame } from '/disks/easy-engine/engine-ts/dist/cardengine/games/module.js';
import '/disks/easy-engine/engine-ts/dist/cardengine/games/register-all.js';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/holdem.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function gv(gid, seat = 0) { const mem = ex.memory; const rp = ex.gview(gid, seat); const len = new DataView(mem.buffer).getUint32(rp, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len))); }

let pass = 0, fail = 0; const lines = [];
for (const [seed, seats, strategy] of [[1, 2, 'call'], [7, 3, 'call'], [42, 4, 'raise'], [99, 2, 'mixed'], [123, 6, 'call'], [2024, 3, 'raise']]) {
  const mod = getGame('holdem');
  const g = mod.create(seed, seats);
  const gid = ex.create(seed, seats);
  let ok = true, reason = '', step = 0;
  const snapshot = () => {
    const w = gv(gid, 0);
    const tChips = g.players.map((p) => p.resources.chips.cur);
    return { w, tChips };
  };
  const check = (tag) => {
    const w = gv(gid, 0);
    const tHole = g.players.map((p) => mod.view(g, p.id).seats[p.id].hand.map((c) => c.uid));
    const wHole = []; for (let s = 0; s < seats; s++) wHole.push(gv(gid, s).seats[s].hand.map((c) => c.uid));
    if (JSON.stringify(tHole) !== JSON.stringify(wHole)) { ok = false; reason = `${tag}: hole ts=${JSON.stringify(tHole.map((h) => h.length))} wasm=${JSON.stringify(wHole.map((h) => h.length))}`; return false; }
    const tChips = g.players.map((p) => p.resources.chips.cur);
    if (JSON.stringify(tChips) !== JSON.stringify(w.x.chips)) { ok = false; reason = `${tag}: chips ts=${JSON.stringify(tChips)} wasm=${JSON.stringify(w.x.chips)}`; return false; }
    if ((g.vars.pot ?? 0) !== w.x.pot) { ok = false; reason = `${tag}: pot ts=${g.vars.pot} wasm=${w.x.pot}`; return false; }
    if ((g.vars.street ?? 0) !== w.x.street) { ok = false; reason = `${tag}: street ts=${g.vars.street} wasm=${w.x.street}`; return false; }
    const tFold = g.players.map((p) => g.vars['fold' + p.id] ?? 0);
    if (JSON.stringify(tFold) !== JSON.stringify(w.x.fold)) { ok = false; reason = `${tag}: fold ts=${JSON.stringify(tFold)} wasm=${JSON.stringify(w.x.fold)}`; return false; }
    if ((g.vars.currentBet ?? 0) !== w.x.currentBet) { ok = false; reason = `${tag}: currentBet ts=${g.vars.currentBet} wasm=${w.x.currentBet}`; return false; }
    if (!g.over && g.flow.actor !== w.turn.actor) { ok = false; reason = `${tag}: actor ts=${g.flow.actor} wasm=${w.turn.actor}`; return false; }
    return true;
  };
  if (!check('init')) { /* fallthrough to report */ }
  while (ok && !g.over && step++ < 300) {
    const actor = g.flow.actor;
    let type;
    if (strategy === 'call') type = 'call';
    else if (strategy === 'raise') type = (step % 3 === 0) ? 'call' : 'raise';
    else type = (step % 5 === 0 ? 'fold' : 'call');
    const tMsg = { type }; const wMsg = { type };
    const trc = mod.intent(g, tMsg, actor);
    const wrc = ex.intent(gid, actor, put(JSON.stringify(wMsg)));
    if ((trc === undefined) !== (wrc === 0)) { ok = false; reason = `step${step}: rc ts=${trc} wasm=${wrc}`; break; }
    if (!check('step' + step)) break;
  }
  const w = gv(gid, 0);
  const tOver = g.over ? g.over.winner : null;
  const wOver = w.over ? w.over.winner : null;
  if (ok && tOver !== wOver) { ok = false; reason = `end winner ts=${tOver} wasm=${wOver}`; }
  const tChips = g.players.map((p) => p.resources.chips.cur);
  if (ok && JSON.stringify(tChips) !== JSON.stringify(w.x.chips)) { ok = false; reason = `end chips ts=${JSON.stringify(tChips)} wasm=${JSON.stringify(w.x.chips)}`; }
  lines.push(`${ok ? 'ok ' : 'X  '} seed=${seed} seats=${seats} ${strategy} steps=${step} winner=${tOver} chips=${JSON.stringify(tChips)}${ok ? '' : ' :: ' + reason}`);
  if (ok) pass++; else fail++;
}
for (const l of lines) console.log(l);
console.log(fail === 0 ? `P1-HOLDEM-ROUND PASS (${pass}/${pass + fail})` : `P1-HOLDEM-ROUND FAIL (${fail})`);
process.exit(fail === 0 ? 0 : 1);
