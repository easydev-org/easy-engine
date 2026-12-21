// P1 — 自走棋 Auto-battler FULL ROUND as one .wasm (AssemblyScript). Mirrors the TS module exactly:
// 5-unit shop (mulberry32), buy/merge-3→next-star (2★×2,3★×4), tribe synergy (+1 per extra), positioned
// nearest-target combat with taunt/frenzy/aoe/shield/burn, round damage = surviving units, HP pool, and
// income (5 + interest floor(gold/10) cap 5 + streak bonus). ABI: create(seed,seats)/intent/gview.
let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump += len; return p; }
class Ret { data: StaticArray<u8> = new StaticArray<u8>(262144); }
const RET = new Ret();
function putStr(s: string): usize { const b = String.UTF8.encode(s, false); const len = b.byteLength; const p = changetype<usize>(RET.data); store<u32>(p, len); memory.copy(p + 4, changetype<usize>(b), len); return p; }
function readStr(ptr: usize): string { const len = load<u32>(ptr); const b = new Uint8Array(len); memory.copy(changetype<usize>(b.buffer), ptr + 4, len); return String.UTF8.decode(b.buffer); }
let rngState: u32 = 0;
function nextRng(): f64 { rngState = rngState + 0x6d2b79f5; let t = rngState; t = (t ^ (t >>> 15)) * (t | 1); t = t ^ (t + ((t ^ (t >>> 7)) * (t | 61))); return <f64>((t ^ (t >>> 14)) >>> 0) / 4294967296.0; }
function randInt(n: i32): i32 { return <i32>Math.floor(nextRng() * <f64>n); }

// unit templates
class Tpl { key: string = ''; name: string = ''; atk: i32 = 0; hp: i32 = 0; cost: i32 = 0; tribe: string = ''; ability: string = ''; }
const TP: Tpl[] = [
  { key: 'u_wolf', name: '狼', atk: 2, hp: 2, cost: 1, tribe: 'beast', ability: 'frenzy' },
  { key: 'u_guard', name: '卫士', atk: 1, hp: 4, cost: 1, tribe: 'human', ability: 'taunt' },
  { key: 'u_mage', name: '法师', atk: 3, hp: 2, cost: 2, tribe: 'human', ability: 'aoe' },
  { key: 'u_knight', name: '骑士', atk: 2, hp: 5, cost: 3, tribe: 'human', ability: 'shield' },
  { key: 'u_dragon', name: '巨龙', atk: 6, hp: 6, cost: 5, tribe: 'dragon', ability: 'burn' },
] as Tpl[];

class Unit { id: i32 = 0; owner: i32 = 0; key: string = ''; name: string = ''; atk: i32 = 0; maxHp: i32 = 0; damage: i32 = 0; tribe: string = 'beast'; star: i32 = 1; pos: i32 = 0; ability: string = ''; shieldUsed: bool = false; synergy: i32 = 0; }
class ShopItem { id: i32 = 0; key: string = ''; name: string = ''; cost: i32 = 0; atk: i32 = 0; hp: i32 = 0; tribe: string = 'beast'; ability: string = ''; }

class G {
  n: i32 = 2; nextId: i32 = 1;
  board: Unit[][] = [];       // seat -> units
  shop: ShopItem[] = [];
  gold: i32[] = []; hp: i32[] = []; streak: i32[] = []; ready: i32 = 0;
  // ready bits per seat
  readyArr: i32[] = [];
  phase: i32 = 0; round: i32 = 1; over: i32 = -2;
}
let G_ = new G();

function livingCount(seat: i32): i32 { let c = 0; const b = G_.board[seat]; for (let i = 0; i < b.length; i++) if (b[i].maxHp - b[i].damage > 0) c++; return c; }
function firstFreePos(seat: i32): i32 { const used: i32[] = []; const b = G_.board[seat]; for (let i = 0; i < b.length; i++) used.push(b[i].pos); let p = 0; while (true) { let hit = false; for (let i = 0; i < used.length; i++) if (used[i] == p) { hit = true; break; } if (!hit) return p; p++; } return p; }

function spawnUnit(seat: i32, key: string, name: string, atk: i32, hp: i32, tribe: string, ability: string, star: i32): Unit {
  const mult = star == 1 ? 1 : star == 2 ? 2 : 4;
  const u = new Unit();
  u.id = G_.nextId; G_.nextId++;
  u.owner = seat; u.key = key; u.name = name; u.atk = atk * mult; u.maxHp = hp * mult; u.damage = 0;
  u.tribe = tribe; u.star = star; u.pos = firstFreePos(seat); u.ability = ability; u.shieldUsed = false; u.synergy = 0;
  G_.board[seat].push(u);
  return u;
}
function tryMerge(seat: i32, key: string, atk: i32, hp: i32): void {
  for (let star = 1; star <= 2; star++) {
    const b = G_.board[seat]; const same: i32[] = [];
    for (let i = 0; i < b.length; i++) if (b[i].key == key && b[i].star == star) same.push(i);
    if (same.length >= 3) {
      const nm = b[same[0]].name;
      // remove three (indices ascending; remove from highest to lowest)
      const rm: i32[] = [same[0], same[1], same[2]];
      // build new board excluding first three matching
      const keep: Unit[] = []; let removed = 0;
      for (let i = 0; i < b.length; i++) { if (removed < 3 && (i == same[0] || i == same[1] || i == same[2])) { removed++; continue; } keep.push(b[i]); }
      G_.board[seat] = keep;
      // TS quirk: tryMerge spawns WITHOUT tribe/ability, so merged units default to beast + no ability.
      spawnUnit(seat, key, nm, atk, hp, 'beast', '', star + 1);
      return;
    }
  }
}
function tribeOf(key: string): string { for (let i = 0; i < TP.length; i++) if (TP[i].key == key) return TP[i].tribe; return 'beast'; }
function abilityOf(key: string): string { for (let i = 0; i < TP.length; i++) if (TP[i].key == key) return TP[i].ability; return ''; }
function applySynergy(seat: i32): void {
  const b = G_.board[seat];
  const tribes: string[] = []; const counts: i32[] = [];
  for (let i = 0; i < b.length; i++) { const t = b[i].tribe; let f = -1; for (let j = 0; j < tribes.length; j++) if (tribes[j] == t) { f = j; break; } if (f < 0) { tribes.push(t); counts.push(1); } else counts[f]++; }
  for (let i = 0; i < b.length; i++) { let n = 0; for (let j = 0; j < tribes.length; j++) if (tribes[j] == b[i].tribe) n = counts[j]; b[i].synergy = n >= 2 ? n - 1 : 0; }
}
function refillShop(): void {
  G_.shop = [];
  for (let i = 0; i < 5; i++) { const t = TP[randInt(TP.length)]; const it = new ShopItem(); it.id = G_.nextId; G_.nextId++; it.key = t.key; it.name = t.name; it.cost = t.cost; it.atk = t.atk; it.hp = t.hp; it.tribe = t.tribe; it.ability = t.ability; G_.shop.push(it); }
}

function hit(t: Unit, amount: i32): void {
  let dmg = amount;
  if (t.ability == 'shield' && !t.shieldUsed) { dmg = <i32>Math.ceil(<f64>dmg / 2.0); t.shieldUsed = true; }
  t.damage += dmg;
}

function combat(): void {
  let guard = 0;
  while (guard++ < 500) {
    // sides = seats with living units
    const sides: i32[] = [];
    for (let s = 0; s < G_.n; s++) if (livingCount(s) > 0) sides.push(s);
    if (sides.length <= 1) break;
    for (let si = 0; si < sides.length; si++) {
      const side = sides[si];
      const b = G_.board[side];
      // iterate a snapshot of living units
      const aliveIdx: i32[] = []; for (let i = 0; i < b.length; i++) if (b[i].maxHp - b[i].damage > 0) aliveIdx.push(i);
      for (let ai = 0; ai < aliveIdx.length; ai++) {
        const a = b[aliveIdx[ai]];
        if (a.maxHp - a.damage <= 0) continue;
        // enemies: all other seats with living units
        const foes: Unit[] = [];
        for (let s2 = 0; s2 < G_.n; s2++) { if (s2 == side) continue; const ob = G_.board[s2]; for (let i = 0; i < ob.length; i++) if (ob[i].maxHp - ob[i].damage > 0) foes.push(ob[i]); }
        if (foes.length == 0) break;
        const taunts: Unit[] = []; for (let i = 0; i < foes.length; i++) if (foes[i].ability == 'taunt') taunts.push(foes[i]);
        const pool = taunts.length > 0 ? taunts : foes;
        let target = pool[0]; let best = Math.abs(a.pos - target.pos);
        for (let i = 1; i < pool.length; i++) { const d = Math.abs(a.pos - pool[i].pos); if (d < best) { best = d; target = pool[i]; } }
        const atk = a.atk + a.synergy;
        hit(target, atk);
        if (a.ability == 'frenzy') a.atk = a.atk + 1;
        else if (a.ability == 'aoe') { for (let i = 0; i < foes.length; i++) if (foes[i] != target && Math.abs(foes[i].pos - target.pos) <= 1) hit(foes[i], <i32>Math.ceil(<f64>atk / 2.0)); }
        else if (a.ability == 'burn') hit(target, 2);
      }
    }
  }
  // sweep dead
  for (let s = 0; s < G_.n; s++) { const b = G_.board[s]; const keep: Unit[] = []; for (let i = 0; i < b.length; i++) if (b[i].maxHp - b[i].damage > 0) keep.push(b[i]); G_.board[s] = keep; }
  let topSeat = 0, topN = -1;
  for (let s = 0; s < G_.n; s++) { const n = livingCount(s); if (n > topN) { topN = n; topSeat = s; } }
  let tied = 0; for (let s = 0; s < G_.n; s++) if (livingCount(s) == topN && topN > 0) tied++;
  G_.over = (topN == 0 || tied > 1) ? -1 : topSeat;
}

export function create(seed: i32, seats: i32): i32 {
  inBump = 65536; rngState = seed >>> 0; G_ = new G(); G_.n = seats;
  G_.nextId = 1;
  for (let i = 0; i < seats; i++) G_.nextId++; // heroes ids 1..seats
  G_.board = []; for (let i = 0; i < seats; i++) G_.board.push([]);
  G_.gold = []; G_.hp = []; G_.streak = []; G_.readyArr = [];
  for (let i = 0; i < seats; i++) { G_.gold.push(10); G_.hp.push(10); G_.streak.push(0); G_.readyArr.push(0); }
  G_.phase = 0; G_.round = 1; G_.over = -2;
  refillShop();
  return 1;
}

function getStr(raw: string, key: string): string {
  const k = raw.indexOf('"' + key + '"'); if (k < 0) return '';
  const c = raw.indexOf(':', k); if (c < 0) return '';
  const q1 = raw.indexOf('"', c); if (q1 < 0) return '';
  const q2 = raw.indexOf('"', q1 + 1); if (q2 < 0) return '';
  return raw.substring(q1 + 1, q2);
}
function getInt(raw: string, key: string, def: i32): i32 {
  const k = raw.indexOf('"' + key + '"'); if (k < 0) return def;
  const c = raw.indexOf(':', k); if (c < 0) return def;
  let e = c + 1; while (e < raw.length && raw.charCodeAt(e) == 32) e++;
  let n = ''; while (e < raw.length) { const ch = raw.charCodeAt(e); if (ch >= 48 && ch <= 57) { n += raw.charAt(e); e++; } else break; }
  if (!n.length) return def; return I32.parseInt(n);
}

export function intent(gid: i32, seat: i32, msgPtr: usize): i32 {
  inBump = 65536; // reset input arena (host writes the next message at 65536)
  if (G_.over != -2) return 9;
  if (G_.phase != 0) return 3;
  const raw = readStr(msgPtr); const type = getStr(raw, 'type');
  if (type == 'buy') {
    const id = getInt(raw, 'uid', -1);
    let si = -1; for (let i = 0; i < G_.shop.length; i++) if (G_.shop[i].id == id) { si = i; break; }
    if (si < 0) return 2;
    const it = G_.shop[si];
    if (G_.gold[seat] < it.cost) return 4;
    G_.gold[seat] -= it.cost;
    // remove from shop
    const ns: ShopItem[] = []; for (let i = 0; i < G_.shop.length; i++) if (i != si) ns.push(G_.shop[i]); G_.shop = ns;
    spawnUnit(seat, it.key, it.name, it.atk, it.hp, it.tribe, it.ability, 1);
    tryMerge(seat, it.key, it.atk, it.hp);
    applySynergy(seat);
    return 0;
  }
  if (type == 'place') {
    const id = getInt(raw, 'uid', -1); const pos = getInt(raw, 'pos', -1);
    const b = G_.board[seat];
    for (let i = 0; i < b.length; i++) if (b[i].id == id) { b[i].pos = pos; return 0; }
    return 5;
  }
  if (type == 'refresh') { if (G_.gold[seat] < 1) return 4; G_.gold[seat] -= 1; refillShop(); return 0; }
  if (type == 'ready') {
    G_.readyArr[seat] = 1;
    let all = true; for (let s = 0; s < G_.n; s++) if (G_.readyArr[s] != 1) all = false;
    if (!all) return 0;
    G_.phase = 1;
    combat();
    const w = G_.over;
    if (w >= 0) {
      let dmg = livingCount(w); if (dmg < 1) dmg = 1;
      for (let s = 0; s < G_.n; s++) if (s != w) { G_.hp[s] -= dmg; G_.streak[s] = 0; }
      G_.streak[w] += 1;
    }
    G_.over = -2;
    let alive = 0; let lastAlive = -1; for (let s = 0; s < G_.n; s++) if (G_.hp[s] > 0) { alive++; lastAlive = s; }
    if (alive <= 1) { G_.over = alive == 1 ? lastAlive : -1; return 0; }
    G_.round += 1;
    for (let s = 0; s < G_.n; s++) {
      const b = G_.board[s]; for (let i = 0; i < b.length; i++) b[i].damage = 0;
      const gold = G_.gold[s];
      let interest = <i32>Math.floor(<f64>gold / 10.0); if (interest > 5) interest = 5;
      const streak = G_.streak[s];
      const bonus = streak >= 3 ? 3 : streak >= 2 ? 2 : 0;
      let ng = gold + 5 + interest + bonus; if (ng > 99) ng = 99; G_.gold[s] = ng;
    }
    refillShop(); G_.phase = 0; for (let s = 0; s < G_.n; s++) G_.readyArr[s] = 0;
    return 0;
  }
  return 5;
}

export function gview(gid: i32, seat: i32): usize {
  let out = '{"game":"autochess","title":"自走棋","you":' + seat.toString() + ',"seats":[';
  for (let s = 0; s < G_.n; s++) {
    if (s) out += ',';
    const b = G_.board[s];
    out += '{"seat":' + s.toString() + ',"name":"P' + (s + 1).toString() + '","alive":true,"status":["金币 ' + G_.gold[s].toString() + '","HP ' + G_.hp[s].toString() + '","连胜 ' + G_.streak[s].toString() + '"],"handCount":0,"hand":[],"zones":{"战场":[';
    for (let i = 0; i < b.length; i++) { if (i) out += ','; out += '{"uid":' + b[i].id.toString() + ',"name":"' + b[i].name + ' ' + b[i].atk.toString() + '/' + (b[i].maxHp - b[i].damage).toString() + '"}'; }
    out += ']}}';
  }
  out += '],"table":[';
  for (let i = 0; i < G_.shop.length; i++) { if (i) out += ','; out += '{"uid":' + G_.shop[i].id.toString() + ',"name":"' + G_.shop[i].name + ' (' + G_.shop[i].atk.toString() + '/' + G_.shop[i].hp.toString() + ')","note":"' + G_.shop[i].cost.toString() + '金"}'; }
  out += '],"chips":["' + (G_.phase == 0 ? '准备阶段' : '结束') + '","第 ' + G_.round.toString() + ' 回合"],"turn":{"actor":0,"step":"' + (G_.phase == 0 ? '准备' : '结束') + '","round":' + G_.round.toString() + '},"prompt":';
  if (G_.over == -2 && G_.phase == 0 && seat >= 0 && G_.readyArr[seat] == 0) {
    out += '{"yours":true,"text":"买棋子 / 准备好","actions":[{"type":"buy","label":"买棋子","select":{"from":"table","min":1,"max":1},"choices":[';
    let fc = true;
    for (let i = 0; i < G_.shop.length; i++) { if (G_.shop[i].cost > G_.gold[seat]) continue; if (!fc) out += ','; fc = false; out += G_.shop[i].id.toString(); }
    out += ']},{"type":"refresh","label":"刷新商店"},{"type":"ready","label":"准备好"}]}';
  }
  else out += 'null';
  out += ',"over":';
  out += G_.over == -2 ? 'null' : '{"winner":' + (G_.over == -1 ? '-1' : G_.over.toString()) + ',"text":"done"}';
  out += ',"x":{"phase":' + G_.phase.toString() + ',"round":' + G_.round.toString() + ',"over":' + G_.over.toString() + ',"gold":[';
  for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += G_.gold[s].toString(); }
  out += '],"hp":['; for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += G_.hp[s].toString(); }
  out += '],"streak":['; for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += G_.streak[s].toString(); }
  out += '],"shop":[';
  for (let i = 0; i < G_.shop.length; i++) { if (i) out += ','; out += '{"id":' + G_.shop[i].id.toString() + ',"key":"' + G_.shop[i].key + '","cost":' + G_.shop[i].cost.toString() + '}'; }
  out += '],"boards":[';
  for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += '['; const b = G_.board[s]; for (let i = 0; i < b.length; i++) { if (i) out += ','; out += '{"id":' + b[i].id.toString() + ',"key":"' + b[i].key + '","atk":' + b[i].atk.toString() + ',"maxHp":' + b[i].maxHp.toString() + ',"dmg":' + b[i].damage.toString() + ',"pos":' + b[i].pos.toString() + ',"star":' + b[i].star.toString() + ',"syn":' + b[i].synergy.toString() + '}'; } out += ']'; }
  out += ']}';
  out += '}';
  return putStr(out);
}
