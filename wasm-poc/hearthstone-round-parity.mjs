// P1 parity: 炉石传说 Hearthstone FULL ROUND — drive the REAL TS module (ruleset+behaviours+combat) and
// hearthstone.wasm with the same script; compare turn, HP, mana, decks/hands, board (id/atk/maxHp/dmg/ap),
// weapons and over every step.
import { readFileSync } from 'node:fs';
import { getGame } from '/disks/easy-engine/engine-ts/dist/cardengine/games/module.js';
import '/disks/easy-engine/engine-ts/dist/cardengine/games/register-all.js';
import { stat } from '/disks/easy-engine/engine-ts/dist/cardengine/resolution.js';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/hearthstone.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function gv(gid, seat = 0) { const mem = ex.memory; const rp = ex.gview(gid, seat); const len = new DataView(mem.buffer).getUint32(rp, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len))); }

function tsState(g) {
  const board = g.players.map((p) => [...g.players[p.id].areas.board.items].map((id) => { const e = g.entities.get(id); return { id, key: String(e.def), atk: stat(g, e, 'atk'), maxHp: stat(g, e, 'maxHp'), dmg: e.damage, ap: e.resources?.actions?.cur ?? 0 }; }));
  const weapon = g.players.map((p) => [...g.players[p.id].areas.weapon.items].map((id) => { const e = g.entities.get(id); return { id, dur: stat(g, e, 'durability'), ap: e.resources?.actions?.cur ?? 0 }; }));
  return {
    turnActive: g.turn.active, turnNumber: g.turn.number,
    over: g.over ? (g.over.winner === 'draw' ? -1 : g.over.winner) : -2,
    hp: g.players.map((p) => stat(g, g.entities.get(p.hero), 'hp')),
    mana: g.players.map((p) => { const m = p.resources.mana ?? { cur: 0, max: 0 }; return [m.cur, m.max]; }),
    ap: g.players.map((p) => [g.entities.get(p.hero).resources?.actions?.cur ?? 0]),
    decks: g.players.map((p) => g.players[p.id].areas.deck.items.length),
    hands: g.players.map((p) => g.players[p.id].areas.hand.items.length),
    boards: board, handIds: g.players.map((p) => [...g.players[p.id].areas.hand.items]), weapon,
  };
}

let pass = 0, fail = 0; const lines = [];
for (const [seed, turns] of [[1, 12], [7, 12], [42, 20], [99, 20], [5, 30], [2024, 30]]) {
  const mod = getGame('hearthstone');
  const g = mod.create(seed);
  const gid = ex.create(seed, 2);
  let ok = true, reason = '', step = 0;
  const check = (tag) => {
    const t = tsState(g); const w = gv(gid, 0).x;
    if (JSON.stringify(t) !== JSON.stringify(w)) { ok = false; reason = `${tag}: differs\n  ts=${JSON.stringify(t)}\n  wasm=${JSON.stringify(w)}`; return false; }
    return true;
  };
  if (!check('init')) { lines.push(`X  seed=${seed} :: ${reason}`); fail++; continue; }
  let guard = 0;
  while (ok && !g.over && guard++ < turns) {
    const p = g.turn.active;
    const actorSeat = g.flow.actor; // TS gates play/attack on flow.actor (never synced by beginTurn)
    // 1) play affordable minions from hand
    let played = true;
    while (played && ok && !g.over) {
      played = false;
      if (actorSeat === null) break;
      const hand = [...g.players[actorSeat].areas.hand.items];
      for (const id of hand) {
        const e = g.entities.get(id);
        if (!e) continue;
        const cost = stat(g, e, 'cost');
        const dest = String(e.data.kind) === 'minion' ? 'board' : String(e.data.kind) === 'weapon' ? 'weapon' : 'graveyard';
        if (dest === 'board' && g.players[actorSeat].areas.board.items.length >= 7) continue;
        if (dest === 'weapon' && g.players[actorSeat].areas.weapon.items.length >= 1) continue;
        if (g.players[actorSeat].resources.mana.cur < cost) continue;
        const msg = { type: 'play', actor: id };
        const trc = mod.intent(g, msg, actorSeat); const wrc = ex.intent(gid, actorSeat, put(JSON.stringify(msg)));
        if ((trc === undefined) !== (wrc === 0)) { ok = false; reason = `play ${id} rc ts=${trc} wasm=${wrc}`; break; }
        if (!check('play')) break;
        played = true;
      }
      if (!ok) break;
    }
    if (!ok || g.over) break;
    // 2) attack: each ready board unit attacks the enemy hero (target = player)
    const board = actorSeat === null ? [] : [...g.players[actorSeat].areas.board.items];
    for (const id of board) {
      if (g.over) break;
      const e = g.entities.get(id); if (!e) continue;
      if ((e.resources?.actions?.cur ?? 0) < 1) continue;
      const foe = actorSeat === 0 ? 1 : 0;
      const msg = { type: 'attack', actor: id, target: { kind: 'player', id: foe } };
      const trc = mod.intent(g, msg, actorSeat); const wrc = ex.intent(gid, actorSeat, put(JSON.stringify(msg)));
      if ((trc === undefined) !== (wrc === 0)) { ok = false; reason = `attack ${id} rc ts=${trc} wasm=${wrc}`; break; }
      if (!check('attack')) break;
    }
    if (!ok || g.over) break;
    // 2.5) cast damage spells at the enemy hero / heal spells at our hero (exercises damage/heal)
    if (actorSeat !== null && !g.over) {
      const hand = [...g.players[actorSeat].areas.hand.items];
      for (const id of hand) {
        if (g.over) break;
        const e = g.entities.get(id); if (!e) continue;
        const k = String(e.data.kind); if (k !== 'spell') continue;
        if (g.players[actorSeat].resources.mana.cur < stat(g, e, 'cost')) continue;
        const dmg = e.data.dmg, heal = e.data.heal;
        let target; if (dmg !== undefined) target = { kind: 'player', id: actorSeat === 0 ? 1 : 0 }; else if (heal !== undefined) target = { kind: 'player', id: actorSeat }; else continue;
        const msg = { type: 'play', actor: id, target };
        const trc = mod.intent(g, msg, actorSeat); const wrc = ex.intent(gid, actorSeat, put(JSON.stringify(msg)));
        if ((trc === undefined) !== (wrc === 0)) { ok = false; reason = `spell ${id} rc ts=${trc} wasm=${wrc}`; break; }
        if (!check('spell')) break;
      }
    }
    if (!ok || g.over) break;
    // 2.6) hero power (cost 0)
    if (actorSeat !== null && !g.over) {
      const msg = { type: 'heroPower', actor: g.players[actorSeat].hero };
      const trc = mod.intent(g, msg, actorSeat); const wrc = ex.intent(gid, actorSeat, put(JSON.stringify(msg)));
      if ((trc === undefined) !== (wrc === 0)) { ok = false; reason = `heroPower rc ts=${trc} wasm=${wrc}`; break; }
      if (!check('heroPower')) break;
    }
    if (!ok || g.over) break;
    // 3) end turn
    const msg = { type: 'end' };
    const trc = mod.intent(g, msg, p); const wrc = ex.intent(gid, p, put(JSON.stringify(msg)));
    if ((trc === undefined) !== (wrc === 0)) { ok = false; reason = `end rc ts=${trc} wasm=${wrc}`; break; }
    if (!check('end')) break;
  }
  const s = tsState(g);
  lines.push(`${ok ? 'ok ' : 'X  '} seed=${seed} turns=${guard} winner=${s.over} hp=${JSON.stringify(s.hp)}${ok ? '' : ' :: ' + reason.split('\n')[0]}`);
  if (ok) pass++; else { fail++; if (reason) console.log('  detail seed ' + seed + ':\n' + reason.split('\n').slice(0, 3).join('\n')); }
}
for (const l of lines) console.log(l);
console.log(fail === 0 ? `P1-HEARTHSTONE-ROUND PASS (${pass}/${pass + fail})` : `P1-HEARTHSTONE-ROUND FAIL (${fail})`);
process.exit(fail === 0 ? 0 : 1);
