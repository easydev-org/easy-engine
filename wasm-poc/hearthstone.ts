// P1 — 炉石传说 Hearthstone-like FULL ROUND as one .wasm (AssemblyScript).
// Ports the concrete ruleset used by games/hearthstone.ts (ruleset.ts + behaviours.ts + combat.ts):
// two 30-HP heroes, identical 12-card decks, mana grows to 10, draw 3/4 + 1 each turn start, per-turn
// action points (1 AP for each board minion and the hero), play minion/spell/weapon, attack with board
// units (mutual damage to board targets), hero power, end turn, and death of lethal in-play entities.
// ABI: create(seed,seats=2) / intent(gid,seat,msg) / gview(gid,seat).
let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump += len; return p; }
class Ret { data: StaticArray<u8> = new StaticArray<u8>(524288); }
const RET = new Ret();
function putStr(s: string): usize { const b = String.UTF8.encode(s, false); const len = b.byteLength; const p = changetype<usize>(RET.data); store<u32>(p, len); memory.copy(p + 4, changetype<usize>(b), len); return p; }
function readStr(ptr: usize): string { const len = load<u32>(ptr); const b = new Uint8Array(len); memory.copy(changetype<usize>(b.buffer), ptr + 4, len); return String.UTF8.decode(b.buffer); }
let rngState: u32 = 0;
function nextRng(): f64 { rngState = rngState + 0x6d2b79f5; let t = rngState; t = (t ^ (t >>> 15)) * (t | 1); t = t ^ (t + ((t ^ (t >>> 7)) * (t | 61))); return <f64>((t ^ (t >>> 14)) >>> 0) / 4294967296.0; }
function randInt(n: i32): i32 { return <i32>Math.floor(nextRng() * <f64>n); }

class CardDef { key: string = ''; name: string = ''; kind: string = ''; cost: i32 = 0; atk: i32 = 0; maxHp: i32 = 0; dmg: i32 = -1; heal: i32 = -1; branches: i32 = 0; dmg0: i32 = -1; heal1: i32 = -1; durability: i32 = 0; }
const CARDS: CardDef[] = [
  { key: 'wolf', name: 'Wolf', kind: 'minion', cost: 1, atk: 2, maxHp: 2 } as CardDef,
  { key: 'guard', name: 'Guard', kind: 'minion', cost: 2, atk: 2, maxHp: 5 } as CardDef,
  { key: 'golem', name: 'Golem', kind: 'minion', cost: 4, atk: 5, maxHp: 6 } as CardDef,
  { key: 'dragon', name: 'Dragon', kind: 'minion', cost: 7, atk: 8, maxHp: 8 } as CardDef,
  { key: 'bolt', name: 'Bolt', kind: 'spell', cost: 1, dmg: 2 } as CardDef,
  { key: 'fire', name: 'Fireball', kind: 'spell', cost: 4, dmg: 6 } as CardDef,
  { key: 'heal', name: 'Heal', kind: 'spell', cost: 2, heal: 4 } as CardDef,
  { key: 'versatile', name: 'Versatile', kind: 'spell', cost: 2, branches: 2, dmg0: 2, heal1: 4 } as CardDef,
  { key: 'blade', name: 'Blade', kind: 'weapon', cost: 2, atk: 3, durability: 2 } as CardDef,
];
const DECK: string[] = ['wolf','wolf','guard','guard','golem','golem','dragon','bolt','bolt','fire','heal','heal'];

class Card { id: i32 = 0; key: string = ''; name: string = ''; kind: string = ''; owner: i32 = 0; area: string = ''; cost: i32 = 0; atk: i32 = 0; maxHp: i32 = 0; damage: i32 = 0; dmg: i32 = -1; heal: i32 = -1; branches: i32 = 0; dmg0: i32 = -1; heal1: i32 = -1; duration: i32 = 0; apCur: i32 = 0; apMax: i32 = 0; }
class G {
  cards: Card[] = [];           // by uid index
  hero: i32[] = [0, 0];         // hero uid per seat
  heroHp: i32[] = [30, 30];     // damage counters kept separately
  heroDmg: i32[] = [0, 0];
  heroAp: i32[] = [0, 0]; heroApMax: i32[] = [0, 0];
  manaCur: i32[] = [0, 0]; manaMax: i32[] = [0, 0];
  deck: i32[][] = [[], []]; hand: i32[][] = [[], []]; board: i32[][] = [[], []]; weapon: i32[][] = [[], []];
  grave: i32[][] = [[], []];
  turnActive: i32 = 0; turnNumber: i32 = 1;
  over: i32 = -2; // -2 none, -1 draw, else winner seat
}
let G_ = new G();

function addCard(key: string, owner: i32, area: string): i32 {
  const d = findDef(key);
  const c = new Card();
  c.id = G_.cards.length; // 0-based index; +1 offset handled at construct
  c.key = key; c.name = d.name; c.kind = d.kind; c.owner = owner; c.area = area;
  c.cost = d.cost; c.atk = d.atk; c.maxHp = d.maxHp; c.dmg = d.dmg; c.heal = d.heal; c.branches = d.branches; c.dmg0 = d.dmg0; c.heal1 = d.heal1; c.duration = d.durability;
  G_.cards.push(c);
  return c.id;
}
function findDef(key: string): CardDef { for (let i = 0; i < CARDS.length; i++) if (CARDS[i].key == key) return CARDS[i]; return CARDS[0]; }
function card(id: i32): Card | null { if (id < 0 || id >= G_.cards.length) return null; return G_.cards[id]; }

function draw(p: i32, n: i32): void {
  for (let i = 0; i < n; i++) {
    if (G_.deck[p].length == 0) break;
    if (G_.hand[p].length >= 10) break;
    const id = G_.deck[p].shift(); G_.hand[p].push(id); card(id)!.area = 'hand';
  }
}
function setAp(cur: i32, max: i32, p: i32, idx: i32): void { /* helper unused */ }
function beginTurn(p: i32): void {
  G_.turnActive = p;
  G_.manaMax[p] = G_.manaMax[p] + 1 > 10 ? 10 : G_.manaMax[p] + 1;
  G_.manaCur[p] = G_.manaMax[p];
  // 1 AP for each board minion + hero
  for (let i = 0; i < G_.board[p].length; i++) { const c = card(G_.board[p][i])!; c.apMax = c.apMax > 1 ? c.apMax : 1; c.apCur = 1; }
  G_.heroApMax[p] = G_.heroApMax[p] > 1 ? G_.heroApMax[p] : 1; G_.heroAp[p] = 1;
  draw(p, 1);
}

function hpOf(c: Card): i32 { return c.maxHp - c.damage; }
function heroHp(p: i32): i32 { return 30 - G_.heroDmg[p]; }

function sba(): void {
  // any board/weapon entity at <=0 hp -> graveyard (heroes excluded; hero death only ends the game)
  for (let p = 0; p < 2; p++) {
    const nb: i32[] = []; const b = G_.board[p];
    for (let i = 0; i < b.length; i++) { const c = card(b[i])!; if (hpOf(c) <= 0) { c.area = 'graveyard'; G_.grave[p].push(b[i]); } else nb.push(b[i]); }
    G_.board[p] = nb;
  }
}

function destFor(kind: string): string { if (kind == 'minion') return 'board'; if (kind == 'weapon') return 'weapon'; if (kind == 'spell' || kind == 'secret') return 'graveyard'; return ''; }

function checkOver(): void {
  G_.over = -2;
  const h0 = G_.heroHp[0], h1 = G_.heroHp[1];
  const p0 = 30 - G_.heroDmg[0], p1 = 30 - G_.heroDmg[1];
  if (p0 <= 0 && p1 <= 0) G_.over = -1;
  else if (p0 <= 0) G_.over = 1;
  else if (p1 <= 0) G_.over = 0;
}

function damageHero(p: i32, amount: i32): void { G_.heroDmg[p] += amount; }
function healHero(p: i32, amount: i32): void { G_.heroDmg[p] -= amount; if (G_.heroDmg[p] < 0) G_.heroDmg[p] = 0; }
function damageCard(id: i32, amount: i32): void { const c = card(id); if (c == null) return; c!.damage += amount; }
function healCard(id: i32, amount: i32): void { const c = card(id); if (c == null) return; c!.damage -= amount; if (c!.damage < 0) c!.damage = 0; }

// target = {kind:'entity'|'player', id:N}  -> represented as tKind (0 none,1 entity,2 player), tId
class Tgt { kind: i32 = 0; id: i32 = -1; }
function getTarget(raw: string): Tgt {
  const t = new Tgt();
  const k = raw.indexOf('"target"'); if (k < 0) return t;
  const obj = raw.indexOf('{', k); if (obj < 0) return t;
  const close = raw.indexOf('}', obj); if (close < 0) return t;
  const sub = raw.substring(obj, close + 1);
  if (sub.indexOf('"entity"') >= 0) t.kind = 1; else if (sub.indexOf('"player"') >= 0) t.kind = 2; else t.kind = 0;
  const ik = sub.indexOf('"id"'); if (ik >= 0) { const c = sub.indexOf(':', ik); let e = c + 1; while (e < sub.length && sub.charCodeAt(e) == 32) e++; let n = ''; while (e < sub.length) { const ch = sub.charCodeAt(e); if (ch >= 48 && ch <= 57) { n += sub.charAt(e); e++; } else break; } if (n.length) t.id = I32.parseInt(n); }
  return t;
}
function resolvedId(t: Tgt): i32 { if (t.kind == 1) return t.id; return -1; } // entity uid == card id
function targetPlayer(t: Tgt, fallback: i32): i32 { if (t.kind == 2) return t.id; return fallback; }

export function create(seed: i32, seats: i32): i32 {
  inBump = 65536; rngState = seed >>> 0; G_ = new G();
  // EXACT TS id layout from newGame: it loops players creating their hero THEN their 12 cards, then
  // shuffles that player's deck. So: hero0=1, p0 cards=2..13, hero1=14, p1 cards=15..26.
  G_.cards = [new Card()];          // index 0 unused
  G_.cards.push(new Card());        // index 1 = hero 0
  G_.deck = [[], []]; G_.hand = [[], []]; G_.board = [[], []]; G_.weapon = [[], []]; G_.grave = [[], []];
  // player 0
  { const ids: i32[] = []; for (let i = 0; i < DECK.length; i++) ids.push(addCard(DECK[i], 0, 'deck'));
    for (let i = ids.length - 1; i > 0; i--) { const j = randInt(i + 1); const t = ids[i]; ids[i] = ids[j]; ids[j] = t; } G_.deck[0] = ids; }
  G_.cards.push(new Card());        // index 14 = hero 1
  // player 1
  { const ids: i32[] = []; for (let i = 0; i < DECK.length; i++) ids.push(addCard(DECK[i], 1, 'deck'));
    for (let i = ids.length - 1; i > 0; i--) { const j = randInt(i + 1); const t = ids[i]; ids[i] = ids[j]; ids[j] = t; } G_.deck[1] = ids; }
  G_.heroDmg = [0, 0]; G_.heroAp = [0, 0]; G_.heroApMax = [0, 0];
  G_.manaCur = [0, 0]; G_.manaMax = [0, 0];
  G_.turnActive = 0; G_.turnNumber = 1; G_.over = -2;
  draw(0, 3); draw(1, 4);
  beginTurn(0);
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
  let neg = false; if (e < raw.length && raw.charCodeAt(e) == 45) { neg = true; e++; }
  let n = ''; while (e < raw.length) { const ch = raw.charCodeAt(e); if (ch >= 48 && ch <= 57) { n += raw.charAt(e); e++; } else break; }
  if (!n.length) return def; const v = I32.parseInt(n); return neg ? -v : v;
}

function findInArea(list: i32[], id: i32): i32 { for (let i = 0; i < list.length; i++) if (list[i] == id) return i; return -1; }
function removeAt(list: i32[], idx: i32): void { const o: i32[] = []; for (let i = 0; i < list.length; i++) if (i != idx) o.push(list[i]); }

export function intent(gid: i32, seat: i32, msgPtr: usize): i32 {
  inBump = 65536; // reset input arena (host writes the next message at 65536)
  checkOver(); if (G_.over != -2) return 9;
  const raw = readStr(msgPtr); const type = getStr(raw, 'type');
  if (type == 'end') {
    if (G_.turnActive != seat) return 1;
    G_.turnNumber += 1;
    beginTurn(seat == 0 ? 1 : 0);
    checkOver(); return 0;
  }
  if (type == 'play' || type == 'attack' || type == 'heroPower' || type == 'chooseOne') {
    // TS quirk: perform() gates on canAct() -> state.flow.actor, which beginTurn NEVER updates, so only
    // seat 0 (the initial flow actor) may ever play/attack/heroPower. Reproduce exactly.
    if (seat != 0) return 1;
    const actorId = getInt(raw, 'actor', -1);
    if (type == 'attack') {
      // find actor on board or weapon
      let idx = findInArea(G_.board[seat], actorId);
      let fromWeapon = false;
      if (idx < 0) { idx = findInArea(G_.weapon[seat], actorId); if (idx >= 0) fromWeapon = true; }
      if (idx < 0) return 2; // not on board
      const a = card(actorId)!;
      if (a.apCur < 1) return 3; // no action points
      const t = getTarget(raw);
      if (t.kind == 0) return 4;
      a.apCur -= 1;
      if (t.kind == 2) {
        // hero target: hero takes atk; hero does NOT retaliate
        damageHero(t.id, a.atk);
      } else {
        const tgt = card(t.id); if (tgt == null) return 4;
        const tInBoard = findInArea(G_.board[tgt!.owner], t.id) >= 0;
        if (tInBoard) { damageCard(t.id, a.atk); damageCard(actorId, tgt!.atk); }
        else { damageCard(t.id, a.atk); } // non-board target (weapon/other): only take damage
      }
      if (fromWeapon) { a.duration -= 1; if (a.duration <= 0) { const wi = findInArea(G_.weapon[seat], actorId); if (wi >= 0) { G_.weapon[seat].splice(wi, 1); a.area = 'graveyard'; G_.grave[seat].push(actorId); } } }
      sba(); checkOver(); return 0;
    }
    if (type == 'heroPower') {
      if (actorId != -1 && actorId != 0) { /* hero entity */ }
      if (G_.heroAp[seat] < 1) return 3;
      const cost = 0; // hero 'cost' stat defaults to 0
      if (G_.manaCur[seat] < cost) return 5;
      G_.manaCur[seat] -= cost; G_.heroAp[seat] -= 1;
      sba(); checkOver(); return 0;
    }
    // play / chooseOne: actor must be in hand
    const hi = findInArea(G_.hand[seat], actorId);
    if (hi < 0) return 6;
    const c = card(actorId)!;
    if (G_.manaCur[seat] < c.cost) return 5;
    if (type == 'chooseOne') {
      const choice = getInt(raw, 'choice', -1);
      if (choice < 0 || choice >= c.branches) return 7;
    }
    const dest = destFor(c.kind);
    if (dest == '') return 8;
    if (dest == 'board' && G_.board[seat].length >= 7) return 10;
    if (dest == 'weapon' && G_.weapon[seat].length >= 1) return 10;
    G_.manaCur[seat] -= c.cost;
    // move
    G_.hand[seat].splice(hi, 1);
    c.area = dest;
    if (dest == 'board') { G_.board[seat].push(actorId); c.apMax = c.apMax > 1 ? c.apMax : 1; c.apCur = 0; }
    else if (dest == 'weapon') { G_.weapon[seat].push(actorId); c.apMax = c.apMax > 1 ? c.apMax : 1; c.apCur = 0; }
    else { G_.grave[seat].push(actorId); }
    // card effect (spells); versatile uses choice
    const t = getTarget(raw);
    if (type == 'chooseOne') {
      const choice = getInt(raw, 'choice', -1);
      if (choice == 0 && c.dmg0 >= 0 && t.kind != 0) {
        if (t.kind == 2) damageHero(t.id, c.dmg0); else damageCard(t.id, c.dmg0);
      }
      if (choice == 1 && c.heal1 >= 0) healHero(targetPlayer(t, seat), c.heal1);
    } else {
      const hasTarget = t.kind != 0;
      if (c.dmg >= 0 && hasTarget) { if (t.kind == 2) damageHero(t.id, c.dmg); else damageCard(t.id, c.dmg); }
      if (c.heal >= 0 && hasTarget) { if (t.kind == 2) healHero(t.id, c.heal); else healCard(t.id, c.heal); }
    }
    sba(); checkOver(); return 0;
  }
  return 11;
}

export function gview(gid: i32, seat: i32): usize {
  checkOver();
  let out = '{"game":"hearthstone","title":"炉石传说","you":' + seat.toString() + ',"seats":[';
  for (let p = 0; p < 2; p++) {
    if (p) out += ',';
    out += '{"seat":' + p.toString() + ',"name":"P' + (p + 1).toString() + '","alive":' + (heroHp(p) > 0 ? 'true' : 'false') + ',"status":["HP ' + heroHp(p).toString() + '","法力 ' + G_.manaCur[p].toString() + '/' + G_.manaMax[p].toString() + '"],"handCount":' + G_.hand[p].length.toString() + ',"hand":[';
    if (p == seat) { for (let i = 0; i < G_.hand[p].length; i++) { if (i) out += ','; const c = card(G_.hand[p][i])!; out += '{"uid":' + c.id.toString() + ',"name":"' + c.name + '","kind":"' + c.kind + '","note":"' + c.cost.toString() + '费"}'; } }
    out += '],"zones":{"随从":[';
    for (let i = 0; i < G_.board[p].length; i++) { if (i) out += ','; const c = card(G_.board[p][i])!; out += '{"uid":' + c.id.toString() + ',"name":"' + c.name + ' ' + c.atk.toString() + '/' + hpOf(c).toString() + '","note":"' + (c.apCur > 0 ? 'A' : 'z') + '"}'; }
    out += '],"英雄":[{"uid":' + (9000000 - p).toString() + ',"name":"英雄","rank":"' + heroHp(p).toString() + '"}]';
    out += ',"武器":[';
    for (let i = 0; i < G_.weapon[p].length; i++) { if (i) out += ','; const w = card(G_.weapon[p][i])!; out += '{"uid":' + w.id.toString() + ',"name":"' + w.name + '","rank":"' + w.atk.toString() + '/' + w.duration.toString() + '"}'; }
    out += '],"奥秘":[]';
    out += ',"牌库":[';
    const dk = G_.deck[p].length; for (let i = 0; i < (dk < 6 ? dk : 6); i++) { if (i) out += ','; out += '{"uid":' + (-200 - p * 10 - i).toString() + ',"name":"?","faceDown":true}'; }
    out += ']}}';
  }
  out += '],"table":[],"chips":["回合 ' + G_.turnNumber.toString() + '"],"turn":{"actor":' + G_.turnActive.toString() + ',"step":"main","round":' + G_.turnNumber.toString() + '},"prompt":';
  if (G_.over == -2 && seat >= 0 && G_.turnActive == seat) {
    out += '{"yours":true,"text":"出牌 / 攻击 / 结束回合","actions":[{"type":"play","label":"出牌","select":{"from":"hand","min":1,"max":1},"choices":[';
    let fh = true;
    for (let i = 0; i < G_.hand[seat].length; i++) { const c = card(G_.hand[seat][i])!; if (c.cost > G_.manaCur[seat]) continue; if (!fh) out += ','; fh = false; out += c.id.toString(); }
    out += ']},{"type":"end","label":"结束回合"}]}';
  }
  else out += 'null';
  out += ',"over":';
  out += G_.over == -2 ? 'null' : '{"winner":' + (G_.over == -1 ? '-1' : G_.over.toString()) + ',"text":"done"}';
  out += ',"x":{"turnActive":' + G_.turnActive.toString() + ',"turnNumber":' + G_.turnNumber.toString() + ',"over":' + G_.over.toString() + ',"hp":[' + heroHp(0).toString() + ',' + heroHp(1).toString() + '],"mana":[[';
  out += G_.manaCur[0].toString() + ',' + G_.manaMax[0].toString() + '],[' + G_.manaCur[1].toString() + ',' + G_.manaMax[1].toString() + ']],"ap":[[';
  out += G_.heroAp[0].toString() + '],[' + G_.heroAp[1].toString() + ']],"decks":[' + G_.deck[0].length.toString() + ',' + G_.deck[1].length.toString() + '],"hands":[' + G_.hand[0].length.toString() + ',' + G_.hand[1].length.toString() + '],"boards":[';
  for (let p = 0; p < 2; p++) { if (p) out += ','; out += '['; const b = G_.board[p]; for (let i = 0; i < b.length; i++) { if (i) out += ','; const c = card(b[i])!; out += '{"id":' + c.id.toString() + ',"key":"' + c.key + '","atk":' + c.atk.toString() + ',"maxHp":' + c.maxHp.toString() + ',"dmg":' + c.damage.toString() + ',"ap":' + c.apCur.toString() + '}'; } out += ']'; }
  out += '],"handIds":['; out += '['; for (let i = 0; i < G_.hand[0].length; i++) { if (i) out += ','; out += G_.hand[0][i].toString(); } out += '],['; for (let i = 0; i < G_.hand[1].length; i++) { if (i) out += ','; out += G_.hand[1][i].toString(); } out += ']';
  out += '],"weapon":[';
  for (let p = 0; p < 2; p++) { if (p) out += ','; out += '['; const w = G_.weapon[p]; for (let i = 0; i < w.length; i++) { if (i) out += ','; const c = card(w[i])!; out += '{"id":' + c.id.toString() + ',"dur":' + c.duration.toString() + ',"ap":' + c.apCur.toString() + '}'; } out += ']'; }
  out += ']}';
  out += '}';
  return putStr(out);
}
