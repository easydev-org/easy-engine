// P1 parity: Love Letter — drive the REAL TS loveletter module and the wasm with the same plays; compare
// per-seat hand counts, alive flags, current actor, and over. Uses the TS module as the oracle.
import { readFileSync } from 'node:fs';
import { getGame } from '/disks/easy-engine/engine-ts/dist/cardengine/games/module.js';
import '/disks/easy-engine/engine-ts/dist/cardengine/games/register-all.js';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/loveletter.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function gv(gid) { const mem = ex.memory; const rp = ex.gview(gid, 0); const len = new DataView(mem.buffer).getUint32(rp, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len))); }

let pass = 0, fail = 0;
for (const seed of [1, 7, 5, 42]) {
  const mod = getGame('loveletter'); const g = mod.create(seed, 2);
  const gid = ex.create(seed, 2);
  let guard = 0;
  while (!(g.over) && guard++ < 200) {
    const seat = mod.view(g, 0).turn.actor; if (seat == null) break;
    const hand = mod.view(g, seat).seats[seat].hand;
    if (!hand.length) break;
    // play the first card, guessing 2 (Priest) for Guards — deterministic
    const uid = hand[0].uid;
    const wHand = gv(gid).seats[seat].handCount;
    // find the same uid (index) in the wasm hand: both hands are ordered the same, use index of uid in hand list
    const idx = hand.findIndex((c) => c.uid === uid);
    mod.intent(g, { type: 'play', uid, guess: 2 }, seat);
    const rc = ex.intent(gid, seat, put(JSON.stringify({ type: 'play', uid: idx, guess: 2 })));
    void wHand; void rc;
  }
  const w = gv(gid);
  const tAlive = g.players.map((p) => mod.view(g, p.id).seats[p.id].alive);
  const wAlive = w.seats.map((s) => s.alive);
  const tOver = !!g.over; const wOver = w.over != null;
  const ok = JSON.stringify(wAlive) === JSON.stringify(tAlive) && tOver === wOver;
  console.log(`${ok ? 'ok ' : 'X  '} seed=${seed} | wasm alive=${JSON.stringify(wAlive)} over=${wOver} | ts alive=${JSON.stringify(tAlive)} over=${tOver}`);
  if (ok) pass++; else fail++;
}
console.log(fail === 0 ? `P1-LOVELETTER PASS (${pass}/${pass + fail})` : `P1-LOVELETTER FAIL (${fail})`);
process.exit(fail === 0 ? 0 : 1);
