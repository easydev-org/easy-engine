// P1 parity: 三国杀 Sanguosha FULL ROUND — drive the REAL TS module and sanguosha.wasm with the same
// actions; compare turn/phase, HP, damage, alive, identities, hand contents, equipment, deck tops and over.
import { readFileSync } from 'node:fs';
import { getGame } from '/disks/easy-engine/engine-ts/dist/cardengine/games/module.js';
import '/disks/easy-engine/engine-ts/dist/cardengine/games/register-all.js';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/sanguosha.wasm');
// one wasm INSTANCE per game (matches how the host runs a game: a fresh module per room). AssemblyScript's
// stub runtime has no GC, so long games accumulate strings; a per-game instance keeps each one bounded.
let ex = null;
async function freshInstance() {
  const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
  ex = instance.exports;
  return ex;
}
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
let CUR = { seed: 0, step: 0, tag: '' };
function gv(gid, seat = 0) {
  const mem = ex.memory;
  let rp;
  try { rp = ex.gview(gid, seat); } catch (e) { throw new Error(`gview trap at seed=${CUR.seed} step=${CUR.step} tag=${CUR.tag}: ${e.message}`); }
  const len = new DataView(mem.buffer).getUint32(rp, true);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len)));
}

const IDX = { lord: 0, loyalist: 1, rebel: 2 };
function tsState(g) {
  const hp = (p) => { const h = g.entities.get(p.hero); return Math.max(0, (h.stats.maxHp ?? 4) + (h.mods?.maxHp ?? 0) - (h.damage ?? 0)); };
  return {
    turnActive: g.turn.active, turnNumber: g.turn.number, phase: g.turn.phase,
    over: g.over ? (g.over.winner === 'draw' ? -1 : g.over.winner) : -2,
    promptPlayer: g.prompt ? g.prompt.player : -1,
    promptAllow: g.prompt && g.prompt.allow ? g.prompt.allow[0] : '',
    dying: g.dying ? g.dying.entity : -1,
    alive: g.players.map((p) => g.entities.get(p.hero).area === 'hero' ? 1 : 0),
    hp: g.players.map((p) => hp(p)),
    damage: g.players.map((p) => g.entities.get(p.hero).damage ?? 0),
    actions: g.players.map((p) => g.entities.get(p.hero).resources?.actions?.cur ?? 0),
    identity: g.players.map((p) => IDX[g.entities.get(p.hero).data.identity]),
    handCounts: g.players.map((p) => p.areas.hand.items.length),
    deckCounts: g.players.map((p) => p.areas.deck.items.length),
    hands: g.players.map((p) => [...p.areas.hand.items]),
    equips: g.players.map((p) => [...p.areas.equip.items]),
    deckTop: g.players.map((p) => p.areas.deck.items[0] ?? -1),
    duelA: g.vars['sg:duelA'] ?? -1, duelB: g.vars['sg:duelB'] ?? -1,
  };
}

let pass = 0, fail = 0; const lines = [];
// strategy: 'any' targets the first other seat; 'rebels' targets seats 2/3 so the rebels can all die and
// the lord-side win condition is actually exercised.
for (const [seed, turns, strategy] of [[1, 40, 'any'], [7, 40, 'any'], [42, 60, 'any'], [99, 60, 'any'], [5, 80, 'any'], [2024, 80, 'any'], [123, 60, 'any'], [77, 60, 'any'], [3, 400, 'rebels'], [11, 400, 'rebels'], [2025, 400, 'rebels'], [88, 400, 'rebels'], [314, 400, 'rebels'], [999, 400, 'rebels'], [3, 500, 'duel'], [11, 500, 'duel'], [2025, 500, 'duel'], [88, 500, 'duel'], [314, 500, 'duel'], [999, 500, 'duel'], [417, 500, 'duel'], [515, 500, 'duel'],
  [1, 900, 'kill3'], [7, 900, 'kill3'], [42, 900, 'kill3'], [99, 900, 'kill3'], [5, 900, 'kill3'], [2024, 900, 'kill3'], [123, 900, 'kill3'], [77, 900, 'kill3']]) {
  const mod = getGame('sanguosha');
  const g = mod.create(seed);
  await freshInstance();
  const gid = ex.create(seed, 4); CUR.seed = seed;
  let ok = true, reason = '', step = 0;
  const check = (tag) => {
    CUR.tag = tag; CUR.step = step;
    const t = tsState(g); const w = gv(gid, 0).x;
    if (JSON.stringify(t) !== JSON.stringify(w)) {
      ok = false;
      const keys = Object.keys(t).filter((k) => JSON.stringify(t[k]) !== JSON.stringify(w[k]));
      reason = `${tag}: differs in [${keys.join(',')}]\n  ts=${JSON.stringify(keys.reduce((o, k) => (o[k] = t[k], o), {}))}\n  wasm=${JSON.stringify(keys.reduce((o, k) => (o[k] = w[k], o), {}))}`;
      return false;
    }
    return true;
  };
  if (!check('init')) { lines.push(`X  seed=${seed} :: ${reason}`); fail++; console.log(reason); continue; }

  let guard = 0;
  while (ok && !g.over && guard++ < turns) {
    // resolve a prompt if one is open (respond by passing, or playing a 闪/桃/杀 if legal)
    if (g.prompt) {
      const pseat = g.prompt.player;
      const allow = (g.prompt.allow ?? [])[0];
      const hand = [...g.players[pseat].areas.hand.items];
      const kindFor = { 'sg:shan': 'shan', 'sg:tao': 'tao', 'sg:duelSha': 'sha' }[allow];
      const card = hand.map((id) => g.entities.get(id)).find((e) => e && String(e.data.kind) === kindFor);
      let msg;
      if (card) msg = { type: 'act', action: { type: allow, actor: card.id } };
      else msg = { type: 'pass' };
      const trc = mod.intent(g, msg, pseat); const wrc = ex.intent(gid, pseat, put(JSON.stringify(msg)));
      if ((trc === undefined) !== (wrc === 0)) { ok = false; reason = `prompt rc ts=${trc} wasm=${wrc} msg=${JSON.stringify(msg)}`; break; }
      if (!check('prompt')) break;
      continue;
    }
    const actor = g.flow.actor; const active = g.turn.active;
    let did = false;
    // try an action as flow.actor (only seat 0 can act in the TS quirk)
    if (actor !== null && actor === active) {
      const hand = [...g.players[actor].areas.hand.items];
      const ents = hand.map((id) => g.entities.get(id));
      const sha = ents.find((e) => e && String(e.data.kind) === 'sha');
      const tao = ents.find((e) => e && String(e.data.kind) === 'tao');
      const equip = ents.find((e) => e && String(e.data.kind) === 'equip');
      const duel = ents.find((e) => e && String(e.data.kind) === 'trick');
      const alive = g.players.filter((p) => g.entities.get(p.hero).area === 'hero').map((p) => p.id);
      const circ = (a, b) => Math.min(Math.abs(a - b), 4 - Math.abs(a - b));
      // only seat 0 can act (TS flow quirk), so targets must be within its range (circular distance 1).
      // Prefer in-range rebels so the lord-side win can actually trigger.
      const candidates = alive.filter((s) => s !== actor).sort((x, y) => {
        const inR = (s) => circ(actor, s) <= 1 ? 0 : 1;
        if (inR(x) !== inR(y)) return inR(x) - inR(y);
        const pref = strategy === 'rebels' ? (s) => ([2, 3].includes(s) ? 0 : 1) : () => 0;
        if (pref(x) !== pref(y)) return pref(x) - pref(y);
        return circ(actor, x) - circ(actor, y);
      });
      const foe = strategy === 'kill3'
        ? (alive.includes(3) && actor !== 3 ? 3 : candidates[0])
        : strategy === 'duel'
        ? (alive.filter((s) => s !== actor).sort((x, y) => circ(actor, x) - circ(actor, y))[0])
        : candidates[0];
      let msg = null;
      if (strategy === 'duel' || strategy === 'kill3') {
        if (duel && foe !== undefined) msg = { type: 'act', action: { type: 'sg:duel', actor: duel.id, target: { kind: 'player', id: foe } } };
        else if (sha && foe !== undefined) msg = { type: 'act', action: { type: 'sg:sha', actor: sha.id, target: { kind: 'player', id: foe } } };
      } else if (sha && foe !== undefined) msg = { type: 'act', action: { type: 'sg:sha', actor: sha.id, target: { kind: 'player', id: foe } } };
      else if (equip) msg = { type: 'act', action: { type: 'sg:equip', actor: equip.id } };
      else if (tao) msg = { type: 'act', action: { type: 'sg:tao', actor: tao.id } };
      else if (duel && foe !== undefined) msg = { type: 'act', action: { type: 'sg:duel', actor: duel.id, target: { kind: 'player', id: foe } } };
      if (msg) {
        const before = JSON.stringify(tsState(g).hands);
        const trc = mod.intent(g, msg, actor); const wrc = ex.intent(gid, actor, put(JSON.stringify(msg)));
        const after = JSON.stringify(tsState(g).hands);
        // Only treat as "did" if the action actually changed state (skip rejected repeats)
        if ((trc === undefined) !== (wrc === 0)) { ok = false; reason = `act rc ts=${trc} wasm=${wrc} msg=${JSON.stringify(msg)}`; break; }
        if (!check('act')) break;
        did = (before !== after) || g.over;
      }
    }
    if (!ok) break;
    if (!did) {
      const msg = { type: 'end' };
      const trc = mod.intent(g, msg, active); const wrc = ex.intent(gid, active, put(JSON.stringify(msg)));
      if ((trc === undefined) !== (wrc === 0)) { ok = false; reason = `end rc ts=${trc} wasm=${wrc}`; break; }
      if (!check('end')) break;
    }
  }
  const s = tsState(g);
  lines.push(`${ok ? 'ok ' : 'X  '} seed=${seed}${strategy !== 'any' ? '(' + strategy + ')' : ''} steps=${guard} winner=${s.over} hp=${JSON.stringify(s.hp)} alive=${JSON.stringify(s.alive)}${ok ? '' : ' :: ' + reason.split('\n')[0]}`);
  if (ok) pass++; else { fail++; if (reason) console.log('  detail seed ' + seed + ':\n' + reason.split('\n').slice(0, 3).join('\n')); }
}
for (const l of lines) console.log(l);
console.log(fail === 0 ? `P1-SANGUOSHA-ROUND PASS (${pass}/${pass + fail})` : `P1-SANGUOSHA-ROUND FAIL (${fail})`);
process.exit(fail === 0 ? 0 : 1);
