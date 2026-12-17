// P1 parity: 狼人杀 Werewolf FULL ROUND — drive the REAL TS module and werewolf.wasm with the same script,
// comparing phase, alive flags, potions, pendingHunter, winText, over, and roles at every step.
import { readFileSync } from 'node:fs';
import { getGame } from '/disks/easy-engine/engine-ts/dist/cardengine/games/module.js';
import '/disks/easy-engine/engine-ts/dist/cardengine/games/register-all.js';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/werewolf.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function gv(gid, seat = 0) { const mem = ex.memory; const rp = ex.gview(gid, seat); const len = new DataView(mem.buffer).getUint32(rp, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len))); }

function stateOf(g) {
  return {
    phase: g.vars.phase ?? 0,
    nightKill: g.vars.nightKill ?? -1,
    poison: g.vars.poison ?? -1,
    healPotion: g.vars.healPotion ?? 0,
    poisonPotion: g.vars.poisonPotion ?? 0,
    pendingHunter: g.vars.pendingHunter ?? -1,
    alive: g.players.map((p) => !!g.entities.get(1000 + p.id)?.data.alive),
    roles: g.players.map((p) => String(g.entities.get(1000 + p.id)?.data.role ?? '')),
    over: g.over ? (g.over.winner === 'draw' ? -1 : g.over.winner) : -2,
    winText: g.vars.winText ?? 0,
  };
}
const ROLEIDX = { '狼人': 0, '村民': 1, '预言家': 2, '女巫': 3, '猎人': 4 };

let pass = 0, fail = 0; const lines = [];
for (const [seed, wolfFavor] of [[1,false],[7,false],[42,false],[99,false],[123,false],[2024,false],[5,false],[77,false],[3,true],[11,true],[2025,true],[88,true]]) {
  const mod = getGame('werewolf');
  const g = mod.create(seed, 6);
  const gid = ex.create(seed, 6);
  let ok = true, reason = '', step = 0;
  const check = (tag) => {
    const s = stateOf(g); const w = gv(gid, 0).x;
    const wNorm = { phase: w.phase, nightKill: w.nightKill, poison: w.poison, healPotion: w.healPotion, poisonPotion: w.poisonPotion, pendingHunter: w.pendingHunter, alive: w.alive.map((a) => a === 1), roles: w.roles, over: gv(gid, 0).over ? (gv(gid, 0).over.winner === -1 ? -1 : gv(gid, 0).over.winner) : -2, winText: w.winText };
    if (JSON.stringify(s) !== JSON.stringify(wNorm)) { ok = false; reason = `${tag}: state differs\n  ts=${JSON.stringify(s)}\n  wasm=${JSON.stringify(wNorm)}`; return false; }
    return true;
  };
  if (!check('init')) { lines.push(`X  seed=${seed} :: ${reason}`); fail++; continue; }
  // strategy per phase, driven by TS phase (both must agree)
  while (ok && !g.over && step++ < 60) {
    const phase = g.vars.phase ?? 0;
    const roles = stateOf(g).roles;
    const alive = stateOf(g).alive;
    let msg = null, actor = -1;
    if (phase === 0) {
      actor = roles.findIndex((r, i) => r === '狼人' && alive[i]);
      const target = alive.findIndex((a, i) => a && roles[i] !== '狼人');
      msg = { type: 'kill', target };
    } else if (phase === 1) {
      actor = roles.findIndex((r, i) => r === '预言家' && alive[i]);
      const target = alive.findIndex((a, i) => a && roles[i] === '狼人');
      msg = { type: 'check', target };
    } else if (phase === 2) {
      actor = roles.findIndex((r, i) => r === '女巫' && alive[i]);
      // alternate: heal once, then poison a wolf, then pass
      if (wolfFavor) msg = { type: 'pass' };
      else if ((g.vars.healPotion ?? 0) > 0) msg = { type: 'heal' };
      else if ((g.vars.poisonPotion ?? 0) > 0) { const t = alive.findIndex((a, i) => a && roles[i] === '狼人'); msg = t >= 0 ? { type: 'poison', target: t } : { type: 'pass' }; }
      else msg = { type: 'pass' };
    } else {
      // vote: each alive seat votes for a wolf (or an arbitrary alive if no wolf)
      const voter = alive.findIndex((a, i) => a && (g.vars['vote' + i] === undefined));
      // find first alive who hasn't voted by checking (TS stores votes in entity 999)
      const vd = g.entities.get(999)?.data.votes;
      const votes = vd ? JSON.parse(String(vd)) : {};
      actor = alive.findIndex((a, i) => a && votes[String(i)] === undefined);
      if (actor < 0) { ok = false; reason = 'vote: no voter'; break; }
      const wt = alive.findIndex((a, i) => a && (wolfFavor ? roles[i] !== '狼人' && i !== actor : roles[i] === '狼人'));
      const target = wt >= 0 ? wt : alive.findIndex((a, i) => a && i !== actor);
      msg = { type: 'vote', target };
    }
    if (!msg || actor < 0) { ok = false; reason = `phase ${phase}: no actor/msg`; break; }
    // handle hunter pending shot (anytime)
    if ((g.vars.pendingHunter ?? -1) >= 0) { const h = g.vars.pendingHunter; const t = stateOf(g).alive.findIndex((a, i) => a && i !== h); msg = { type: 'shoot', target: t }; actor = h; }
    const trc = mod.intent(g, msg, actor);
    const wrc = ex.intent(gid, actor, put(JSON.stringify(msg)));
    if ((trc === undefined) !== (wrc === 0)) { ok = false; reason = `step${step} msg=${JSON.stringify(msg)} rc ts=${trc} wasm=${wrc}`; break; }
    if (!check('step' + step)) break;
  }
  const s = stateOf(g);
  lines.push(`${ok ? 'ok ' : 'X  '} seed=${seed}${wolfFavor?'(wolffav)':''} over=${stateOf(g).over} steps=${step} over=${s.over} winText=${s.winText} alive=${JSON.stringify(s.alive)}${ok ? '' : ' :: ' + reason}`);
  if (ok) pass++; else fail++;
}
for (const l of lines) console.log(l);
console.log(fail === 0 ? `P1-WEREWOLF-ROUND PASS (${pass}/${pass + fail})` : `P1-WEREWOLF-ROUND FAIL (${fail})`);
process.exit(fail === 0 ? 0 : 1);
