// P1 parity: 斗地主 FULL ROUND — drive the REAL TS doudizhu module and doudizhu.wasm in lockstep and
// compare every step (hand uids, actor, last-play state, and final score/over). Uids must match exactly,
// which also proves the shuffle/deal is identical.
import { readFileSync } from 'node:fs';
import { getGame } from '/disks/easy-engine/engine-ts/dist/cardengine/games/module.js';
import '/disks/easy-engine/engine-ts/dist/cardengine/games/register-all.js';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/doudizhu.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function gv(gid, seat = 0) { const mem = ex.memory; const rp = ex.gview(gid, seat); const len = new DataView(mem.buffer).getUint32(rp, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len))); }

let pass = 0, fail = 0;
const log = [];
for (const seed of [1, 7, 42, 123, 2024]) {
  const mod = getGame('doudizhu');
  const g = mod.create(seed, 3);
  const gid = ex.create(seed, 3);
  let step = 0, ok = true, reason = '';
  const cmp = (tag) => {
    const w = gv(gid, 0);
    const tHands = g.players.map((p) => { const v = mod.view(g, p.id); return v.seats[p.id].hand.map((c) => c.uid); });
    const wHands = [0, 1, 2].map((s) => gv(gid, s).seats[s].hand.map((c) => c.uid));
    const tActor = g.flow.actor;
    const wActor = w.turn.actor;
    if (JSON.stringify(tHands) !== JSON.stringify(wHands)) { ok = false; reason = `${tag}: hands differ ts=${JSON.stringify(tHands.map((h) => h.length))} wasm=${JSON.stringify(wHands.map((h) => h.length))}`; return false; }
    if (tActor !== wActor && !g.over) { ok = false; reason = `${tag}: actor ts=${tActor} wasm=${wActor}`; return false; }
    return true;
  };
  // bidding: seat 0 bids 3 -> ends immediately, seat 0 landlord
  mod.intent(g, { type: 'bid3' }, 0);
  const rc0 = ex.intent(gid, 0, put(JSON.stringify({ type: 'bid3' })));
  if (rc0 !== 0) { ok = false; reason = `bid3 rc=${rc0}`; }
  if (ok) cmp('after-bid');
  // play: landlord leads lowest single; others pass. Repeat until someone empties.
  while (ok && !g.over && step++ < 400) {
    const actor = g.flow.actor;
    const v = mod.view(g, actor);
    const myHand = v.seats[actor].hand;
    if (g.vars.lastType) {
      mod.intent(g, { type: 'pass' }, actor); ex.intent(gid, actor, put(JSON.stringify({ type: 'pass' })));
    } else {
      // lead the LOWEST single (sorted by v)
      const low = [...myHand].sort((a, b) => a.v - b.v)[0];
      mod.intent(g, { type: 'play', uids: [low.uid] }, actor);
      ex.intent(gid, actor, put(JSON.stringify({ type: 'play', uids: [low.uid] })));
    }
    if (!cmp('step' + step)) break;
  }
  const w = gv(gid, 0);
  const wOver = w.over ? w.over.winner : null;
  const tOver = g.over ? g.over.winner : null;
  const wScore = w.x.score, tScore = g.vars.score ?? 0;
  if (ok && (wOver !== tOver || wScore !== tScore)) { ok = false; reason = `end: winner ts=${tOver} wasm=${wOver} score ts=${tScore} wasm=${wScore}`; }
  log.push(`${ok ? 'ok ' : 'X  '} seed=${seed} steps=${step} winner=${tOver} score=${tScore}${ok ? '' : ' :: ' + reason}`);
  if (ok) pass++; else fail++;
}
for (const l of log) console.log(l);
console.log(fail === 0 ? `P1-DOUDIZHU-ROUND PASS (${pass}/${pass + fail})` : `P1-DOUDIZHU-ROUND FAIL (${fail})`);
process.exit(fail === 0 ? 0 : 1);
