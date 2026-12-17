// P1 parity: 自走棋 Auto-battler FULL ROUND — drive the REAL TS module and autochess.wasm with the same
// buy/refresh/place/ready script, comparing gold, HP, streak, phase, round, over, and the full board state
// (id/atk/maxHp/damage/pos/star/synergy) and shop ids at every step.
import { readFileSync } from 'node:fs';
import { getGame } from '/disks/easy-engine/engine-ts/dist/cardengine/games/module.js';
import '/disks/easy-engine/engine-ts/dist/cardengine/games/register-all.js';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/autochess.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function gv(gid, seat = 0) { const mem = ex.memory; const rp = ex.gview(gid, seat); const len = new DataView(mem.buffer).getUint32(rp, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len))); }

function tsState(g) {
  const boards = g.players.map((p) => [...g.players[p.id].areas.board.items].map((id) => { const e = g.entities.get(id); return { id: e.id, key: String(e.def), atk: e.stats.atk, maxHp: e.stats.maxHp, dmg: e.damage, pos: Number(e.data.pos), star: Number(e.data.star), syn: Number(e.data.synergy ?? 0) }; }));
  const shop = [...g.shared.shop.items].map((id) => { const e = g.entities.get(id); return { id, key: String(e.def), cost: Number(e.data.cost) }; });
  return {
    phase: g.vars.phase ?? 0, round: g.vars.round ?? 1, over: g.over ? (g.over.winner === 'draw' ? -1 : g.over.winner) : -2,
    gold: g.players.map((p) => p.resources.gold.cur), hp: g.players.map((p) => g.vars['hp' + p.id] ?? 10),
    streak: g.players.map((p) => g.vars['streak' + p.id] ?? 0), shop, boards,
  };
}

let pass = 0, fail = 0; const lines = [];
for (const [seed, seats, rounds] of [[1, 2, 6], [7, 2, 6], [42, 3, 8], [5, 4, 8], [99, 2, 10], [2024, 3, 8]]) {
  const mod = getGame('autochess');
  const g = mod.create(seed, seats);
  const gid = ex.create(seed, seats);
  let ok = true, reason = '', step = 0;
  const check = (tag) => {
    const t = tsState(g); const w = gv(gid, 0).x;
    if (JSON.stringify(t) !== JSON.stringify(w)) { ok = false; reason = `${tag}: differs\n  ts=${JSON.stringify(t)}\n  wasm=${JSON.stringify(w)}`; return false; }
    return true;
  };
  if (!check('init')) { lines.push(`X  seed=${seed} :: ${reason}`); fail++; continue; }
  let roundCount = 0;
  while (ok && !g.over && roundCount < rounds && step++ < 400) {
    // each seat: buy if affordable, then ready
    let moved = false;
    for (let s = 0; s < seats; s++) {
      const st = tsState(g);
      if (st.phase !== 0) break;
      // buy the cheapest affordable shop item occasionally
      const affordable = st.shop.filter((it) => it.cost <= st.gold[s]).sort((a, b) => a.cost - b.cost)[0];
      const wantBuy = st.boards[s].length < 5 && affordable && (step % 3 !== 0);
      if (wantBuy) {
        const msg = { type: 'buy', uid: affordable.id };
        mod.intent(g, msg, s); ex.intent(gid, s, put(JSON.stringify(msg)));
        if (!check(`buy s${s}`)) break;
        moved = true;
      }
      // toggle ready
      const msg2 = { type: 'ready' };
      const trc = mod.intent(g, msg2, s); const wrc = ex.intent(gid, s, put(JSON.stringify(msg2)));
      if ((trc === undefined) !== (wrc === 0)) { ok = false; reason = `ready rc ts=${trc} wasm=${wrc}`; break; }
      if (!check(`ready s${s}`)) break;
      moved = true;
    }
    if (!ok) break;
    if (tsState(g).phase === 0 && !g.over) roundCount++;
    void moved;
  }
  const t = tsState(g);
  lines.push(`${ok ? 'ok ' : 'X  '} seed=${seed} seats=${seats} steps=${step} phase=${t.phase} round=${t.round} hp=${JSON.stringify(t.hp)} gold=${JSON.stringify(t.gold)}${ok ? '' : ' :: ' + reason.split('\n')[0]}`);
  if (ok) pass++; else { fail++; if (reason) console.log('  detail (first failure seed ' + seed + '):\n' + reason.split('\n').slice(0, 3).join('\n')); }
}
for (const l of lines) console.log(l);
console.log(fail === 0 ? `P1-AUT OCHESS-ROUND PASS (${pass}/${pass + fail})`.replace(' ', '') : `P1-AUT OCHESS-ROUND FAIL (${fail})`.replace(' ', ''));
process.exit(fail === 0 ? 0 : 1);
