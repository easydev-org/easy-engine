// P1 parity: 斗地主 FULL ROUND (hard) — compare every step with the real TS module, varying the landlord via
// different bids, and playing pairs/triples/bombs/rockets when available so classify paths run in-round.
import { readFileSync } from 'node:fs';
import { getGame } from '/disks/easy-engine/engine-ts/dist/cardengine/games/module.js';
import '/disks/easy-engine/engine-ts/dist/cardengine/games/register-all.js';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/doudizhu.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function gv(gid, seat = 0) { const mem = ex.memory; const rp = ex.gview(gid, seat); const len = new DataView(mem.buffer).getUint32(rp, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len))); }

const RANKVAL = { '3':3,'4':4,'5':5,'6':6,'7':7,'8':8,'9':9,'10':10,'J':11,'Q':12,'K':13,'A':14,'2':15,'小王':16,'大王':17 };
const valOf = (c) => c.v ?? RANKVAL[c.rank] ?? RANKVAL[c.name];
// pick a legal group to lead: try 4-of-kind (bomb), then triple, then pair, then single
function pickLead(hand) {
  const byV = new Map();
  for (const c of hand) { const v = valOf(c); if (!byV.has(v)) byV.set(v, []); byV.get(v).push(c); }
  const groups = [...byV.values()].sort((a, b) => b.length - a.length || a[0].v - b[0].v);
  for (const g of groups) if (g.length >= 4) return g.slice(0, 4);
  for (const g of groups) if (g.length >= 3) return g.slice(0, 3);
  for (const g of groups) if (g.length >= 2) return g.slice(0, 2);
  return [hand.slice().sort((a, b) => a.v - b.v)[0]];
}

let pass = 0, fail = 0; const lines = [];
const cases = [
  [1, 0, [0, 0, 0]],  // all pass -> redeal-ish; we instead bid seat0 1
];
for (const [seed, bidSeat, bids] of [[11, 0, 'bid1'], [22, 1, 'bid2'], [33, 2, 'bid3'], [44, 0, 'bid3'], [55, 1, 'bid1']]) {
  const mod = getGame('doudizhu');
  const g = mod.create(seed, 3);
  const gid = ex.create(seed, 3);
  let ok = true, reason = '', step = 0;
  const handsOf = (seat) => gv(gid, seat).seats[seat].hand.map((c) => c.uid);
  // BIDDING: every seat passes except `bidSeat` who bids per `bids`; then others pass (cannot bid lower)
  const order = [0, 1, 2];
  // drive bidding by TS actor
  while ((g.vars.phase ?? 0) === 0 && ok && step++ < 10) {
    const actor = g.flow.actor;
    // decide: if actor === bidSeat -> bid value; else pass (bid 0)
    let msg;
    if (actor === bidSeat) msg = { type: bids, };
    else msg = { type: 'bid', value: 0 };
    // if high bid already >= our bid, just pass
    if (actor === bidSeat && bids === 'bid1' && (g.vars.highBid ?? 0) >= 1) msg = { type: 'bid', value: 0 };
    if (actor === bidSeat && bids === 'bid2' && (g.vars.highBid ?? 0) >= 2) msg = { type: 'bid', value: 0 };
    const before = mod.view(g, 0).turn.actor;
    mod.intent(g, msg, actor);
    const rc = ex.intent(gid, actor, put(JSON.stringify(msg)));
    const w = gv(gid, 0);
    if ((g.vars.phase ?? 0) === 1 && w.x.phase !== 1) { ok = false; reason = `bid: wasm phase=${w.x.phase}`; break; }
    if (g.vars.landlord !== (w.x.landlord >= 0 ? w.x.landlord : -1) && (g.vars.phase ?? 0) === 1) { ok = false; reason = `landlord ts=${g.vars.landlord} wasm=${w.x.landlord}`; break; }
    void before; void rc;
  }
  // ensure we entered play
  if (ok && (g.vars.phase ?? 0) !== 1) { ok = false; reason = 'did not enter play'; }
  // PLAY: lead multi-card groups; respond by passing (or beat with a bigger single is skipped)
  while (ok && !g.over && step++ < 500) {
    const actor = g.flow.actor;
    const v = mod.view(g, actor);
    const myHand = v.seats[actor].hand;
    let msg;
    if (g.vars.lastType) {
      // try to beat with a bomb if we have one, else pass
      const byV = new Map();
      for (const c of myHand) { const vv = valOf(c); if (!byV.has(vv)) byV.set(vv, []); byV.get(vv).push(c); }
      const four = [...byV.values()].find((gr) => gr.length >= 4);
      if (four && g.vars.lastPlayType !== 'bomb' && g.vars.lastPlayType !== 'rocket') msg = { type: 'play', uids: four.slice(0, 4).map((c) => c.uid) };
      else msg = { type: 'pass' };
    } else {
      msg = { type: 'play', uids: pickLead(myHand).map((c) => c.uid) };
    }
    const trc = mod.intent(g, msg, actor);
    const wrc = ex.intent(gid, actor, put(JSON.stringify(msg)));
    if ((trc === undefined) !== (wrc === 0)) { ok = false; reason = `step${step}: rc ts=${trc} wasm=${wrc} msg=${JSON.stringify(msg).slice(0,80)}`; break; }
    if (trc !== undefined) { ok = false; reason = `step${step}: illegal by TS: ${trc} msg=${JSON.stringify(msg).slice(0,80)}`; break; }
    // compare hands + actor
    const tHands = [0, 1, 2].map((s) => mod.view(g, s).seats[s].hand.map((c) => c.uid));
    const wHands = [0, 1, 2].map((s) => handsOf(s));
    if (JSON.stringify(tHands) !== JSON.stringify(wHands)) { ok = false; reason = `step${step}: hands ${JSON.stringify(tHands.map((h) => h.length))} vs ${JSON.stringify(wHands.map((h) => h.length))}`; break; }
    if (!g.over && g.flow.actor !== gv(gid, 0).turn.actor) { ok = false; reason = `step${step}: actor`; break; }
  }
  const w = gv(gid, 0);
  const tOver = g.over ? g.over.winner : null;
  const wOver = w.over ? w.over.winner : null;
  if (ok && (tOver !== wOver || (g.vars.score ?? 0) !== w.x.score)) { ok = false; reason = `end winner ${tOver}/${wOver} score ${g.vars.score}/${w.x.score}`; }
  lines.push(`${ok ? 'ok ' : 'X  '} seed=${seed} bidSeat=${bidSeat} landlord=${g.vars.landlord} steps=${step} winner=${tOver} score=${g.vars.score}${ok ? '' : ' :: ' + reason}`);
  if (ok) pass++; else fail++;
}
for (const l of lines) console.log(l);
console.log(fail === 0 ? `P1-DOUDIZHU-ROUND2 PASS (${pass}/${pass + fail})` : `P1-DOUDIZHU-ROUND2 FAIL (${fail})`);
process.exit(fail === 0 ? 0 : 1);
