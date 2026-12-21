// P1 — 三国杀 Sanguosha FULL ROUND as one .wasm (AssemblyScript). Faithful port of cardengine/sanguosha.ts:
// 4-player identity game (主公/忠臣/反贼/反贼), circular distance + equipment ranges, mixed 12-card decks with
// per-card suit/rank (ids 9000000+seat*1000+k), 杀→闪 response window (pass = take 1 damage), 桃 heal /
// 濒死 rescue, equipment slots, 决斗 alternating 杀, discard-to-hp at end turn, and identity win conditions.
// The dying rule is deterministic (+ no prompt for a dead victim), so it is implemented directly.
// perform() gates on flow.actor, which sgBeginTurn advances with the active seat (same as TS).
// ABI: create(seed,seats) / intent(gid,seat,msg) / gview(gid,seat).
let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump += len; return p; }
class Ret { data: StaticArray<u8> = new StaticArray<u8>(524288); }
const RET = new Ret();
function putStr(s: string): usize { const b = String.UTF8.encode(s, false); const len = b.byteLength; const p = changetype<usize>(RET.data); store<u32>(p, len); memory.copy(p + 4, changetype<usize>(b), len); return p; }
function readStr(ptr: usize): string { const len = load<u32>(ptr); const b = new Uint8Array(len); memory.copy(changetype<usize>(b.buffer), ptr + 4, len); return String.UTF8.decode(b.buffer); }
let rngState: u32 = 0;
function nextRng(): f64 { rngState = rngState + 0x6d2b79f5; let t = rngState; t = (t ^ (t >>> 15)) * (t | 1); t = t ^ (t + ((t ^ (t >>> 7)) * (t | 61))); return <f64>((t ^ (t >>> 14)) >>> 0) / 4294967296.0; }
function randInt(n: i32): i32 { return <i32>Math.floor(nextRng() * <f64>n); }

const POOL: string[] = ['sha','sha','sha','shan','shan','tao','sword','horseAtk','horseDef','duel'];
const SUITS: string[] = ['spade','heart','club','diamond'];

function defKind(key: string): string {
  if (key == 'sha') return 'sha';
  if (key == 'shan') return 'shan';
  if (key == 'tao') return 'tao';
  if (key == 'sword' || key == 'crossbow' || key == 'horseAtk' || key == 'horseDef') return 'equip';
  return 'trick';
}
function defName(key: string): string {
  if (key == 'sha') return '杀'; if (key == 'shan') return '闪'; if (key == 'tao') return '桃';
  if (key == 'sword') return '青釭剑'; if (key == 'crossbow') return '诸葛连弩';
  if (key == 'horseAtk') return '赤兔(-1马)'; if (key == 'horseDef') return '的卢(+1马)'; if (key == 'duel') return '决斗';
  return key;
}
function defSlot(key: string): string { if (key == 'sword' || key == 'crossbow') return 'weapon'; if (key == 'horseAtk') return 'horseAtk'; if (key == 'horseDef') return 'horseDef'; return ''; }
function defRange(key: string): i32 { return key == 'sword' ? 1 : key == 'crossbow' ? 1 : 0; }
function defHA(key: string): i32 { return key == 'horseAtk' ? 1 : 0; }
function defHD(key: string): i32 { return key == 'horseDef' ? 1 : 0; }
function defUnlim(key: string): bool { return key == 'crossbow'; }

class Card { id: i32 = 0; owner: i32 = 0; key: string = ''; kind: string = ''; suit: string = ''; rank: i32 = 0; loc: string = 'deck'; }
class G {
  n: i32 = 4;
  cards: Card[] = [];
  deck: i32[][] = [[], [], [], []]; hand: i32[][] = [[], [], [], []]; equip: i32[][] = [[], [], [], []]; grave: i32[] = [];
  maxHp: i32[] = [4,4,4,4]; damage: i32[] = [0,0,0,0]; identity: i32[] = [0,1,2,2]; actions: i32[] = [0,0,0,0];
  turnActive: i32 = 0; turnNumber: i32 = 1; phase: string = 'play';
  flowActor: i32 = 0;
  // prompt
  promptPlayer: i32 = -1; promptAllow: string = ''; onPassTarget: i32 = -1; onPassAmount: i32 = 0; onPassSource: i32 = -1; promptReason: string = '';
  promptQueue: i32[] = [];
  pending: Eff[] = [];
  dyingEntity: i32 = -1; // hero id
  duelA: i32 = -1; duelB: i32 = -1;
  over: i32 = -2;
}
let G_ = new G();
const cardPool: Card[] = [];
let poolUsed: i32 = 0;
function allocCard(): Card {
  if (poolUsed < cardPool.length) { const c = cardPool[poolUsed]; poolUsed++; c.id = 0; c.owner = 0; c.key = ''; c.kind = ''; c.suit = ''; c.rank = 0; c.loc = 'deck'; return c; }
  const c = new Card(); cardPool.push(c); poolUsed++; return c;
}
function resetGame(seats: i32): void {
  G_.n = seats;
  G_.cards.length = 0;
  for (let s = 0; s < 4; s++) { G_.deck[s].length = 0; G_.hand[s].length = 0; G_.equip[s].length = 0; }
  G_.grave.length = 0;
  G_.promptQueue.length = 0; G_.pending.length = 0;
  G_.turnActive = 0; G_.turnNumber = 1; G_.phase = 'play'; G_.flowActor = 0; G_.over = -2;
  G_.promptPlayer = -1; G_.promptAllow = ''; G_.promptReason = ''; G_.onPassTarget = -1; G_.onPassAmount = 0; G_.onPassSource = -1;
  G_.dyingEntity = -1; G_.duelA = -1; G_.duelB = -1;
  poolUsed = 0;
}

class Eff { kind: i32 = 0; id: i32 = 0; to: string = ''; player: i32 = -1; amount: i32 = 0; source: i32 = -1; }
const E_MOVE = 1; const E_DAMAGE = 2; const E_HEAL = 3; const E_PROMPT = 4; const E_SPEND = 5;

function heroIdOf(seat: i32): i32 { return seat + 1; } // heroes are ids 1..4
function seatOfHero(id: i32): i32 { return id - 1; }
function hpOf(seat: i32): i32 { const v = G_.maxHp[seat] - G_.damage[seat]; return v > 0 ? v : 0; }
// hero area liveness (area 'hero' vs 'graveyard')
let heroAlive: bool[] = [true, true, true, true];

function findIdx(id: i32): i32 { for (let i = 0; i < G_.cards.length; i++) if (G_.cards[i].id == id) return i; return -1; }
function cardIdx(id: i32): Card | null { const i = findIdx(id); return i < 0 ? null : G_.cards[i]; }

function removeFrom(list: i32[], id: i32): void { for (let i = 0; i < list.length; i++) if (list[i] == id) { list.splice(i, 1); return; } }

function moveCard(id: i32, to: string): void {
  const c = cardIdx(id); if (c == null) return;
  const s = seatOfCard(c!);
  // remove from current location
  const cur = c!.loc;
  if (cur == 'deck') removeFrom(G_.deck[s], id);
  else if (cur == 'hand') removeFrom(G_.hand[s], id);
  else if (cur == 'equip') removeFrom(G_.equip[s], id);
  else if (cur == 'grave') removeFrom(G_.grave, id);
  // add to dest
  if (to == 'deck') G_.deck[s].push(id);
  else if (to == 'hand') G_.hand[s].push(id);
  else if (to == 'equip') G_.equip[s].push(id);
  else G_.grave.push(id);
  c!.loc = to;
  if (to == 'grave' && c!.kind == 'equip') { /* nothing */ }
}
function seatOfCard(c: Card): i32 { return c.owner; }

function drawCards(seat: i32, n: i32): void {
  for (let i = 0; i < n; i++) {
    if (G_.deck[seat].length == 0) break;
    const id = G_.deck[seat].shift(); G_.hand[seat].push(id); cardIdx(id)!.loc = 'hand';
  }
}

function equipSum(seat: i32, key: string): i32 {
  let n = 0; const e = G_.equip[seat];
  for (let i = 0; i < e.length; i++) { const c = cardIdx(e[i])!; if (key == 'range') n += defRange(c.key); else if (key == 'horseAtk') n += defHA(c.key); else if (key == 'horseDef') n += defHD(c.key); }
  return n;
}
function attackRange(seat: i32): i32 { return 1 + equipSum(seat, 'range') + equipSum(seat, 'horseAtk'); }
function circDist(a: i32, b: i32): i32 { const d = a > b ? a - b : b - a; const n = G_.n; const alt = n - d; return d < alt ? d : alt; }
function effDistance(from: i32, to: i32): i32 { if (from == to) return 0; let v = circDist(from, to) + equipSum(to, 'horseDef') - equipSum(from, 'horseAtk'); return v < 1 ? 1 : v; }
function inRange(from: i32, to: i32): bool { if (from == to) return false; return effDistance(from, to) <= attackRange(from); }
function hasUnlimitedSha(seat: i32): bool { const e = G_.equip[seat]; for (let i = 0; i < e.length; i++) { const c = cardIdx(e[i])!; if (defSlot(c.key) == 'weapon' && defUnlim(c.key)) return true; } return false; }
function equipIn(seat: i32, slot: string): i32 { const e = G_.equip[seat]; for (let i = 0; i < e.length; i++) { const c = cardIdx(e[i])!; if (defSlot(c.key) == slot) return c.id; } return -1; }

function orderFrom(first: i32): i32[] {
  const out: i32[] = []; for (let i = 0; i < G_.n; i++) out.push((first + i) % G_.n); return out;
}

function checkWin(): void {
  if (G_.over != -2) return;
  const aliveBy: i32[][] = [[], [], []]; // lord, loyalist, rebel
  for (let s = 0; s < G_.n; s++) if (heroAlive[s] && hpOf(s) > 0) aliveBy[G_.identity[s]].push(s);
  if (aliveBy[0].length == 0) { G_.over = aliveBy[2].length > 0 ? aliveBy[2][0] : -1; return; }
  if (aliveBy[2].length == 0) { G_.over = aliveBy[0][0]; }
}

// ---- prompt / dying / pipeline ----
function setPrompt(player: i32, allow: string, reason: string): void { G_.promptPlayer = player; G_.promptAllow = allow; G_.promptReason = reason; G_.onPassTarget = -1; G_.onPassAmount = 0; G_.onPassSource = -1; }
function setPromptPass(player: i32, allow: string, reason: string, target: i32, amount: i32, source: i32): void { G_.promptPlayer = player; G_.promptAllow = allow; G_.promptReason = reason; G_.onPassTarget = target; G_.onPassAmount = amount; G_.onPassSource = source; }

function firstLethalSeat(): i32 { for (let s = 0; s < G_.n; s++) if (heroAlive[s] && G_.damage[s] >= G_.maxHp[s]) return s; return -1; }

function enterDying(seat: i32): void {
  G_.dyingEntity = heroIdOf(seat);
  if (!(heroAlive[seat] && G_.damage[seat] >= G_.maxHp[seat])) return;
  const order = orderFrom(seat);
  G_.promptQueue = order;
  const first = G_.promptQueue.shift();
  setPrompt(first, 'sg:tao', '濒死求桃: save ' + seat.toString());
}

function commitDeath(seat: i32): void {
  heroAlive[seat] = false;
  const ev = seat;
  void ev;
  checkWin();
}

function handleDeaths(): void {
  let guard = 0;
  while (guard++ < 64) {
    if (G_.promptPlayer >= 0 || G_.dyingEntity >= 0) return;
    const v = firstLethalSeat();
    if (v < 0) return;
    // interception by the dying rule (active): every lethal player enters dying
    enterDying(v);
    if (G_.promptPlayer >= 0 || G_.dyingEntity >= 0) return;
  }
}

function closePrompt(): void {
  G_.promptPlayer = -1; G_.promptAllow = ''; G_.promptReason = '';
  while (G_.promptQueue.length > 0) {
    const next = G_.promptQueue.shift();
    if (G_.dyingEntity >= 0) {
      const seat = seatOfHero(G_.dyingEntity);
      if (!(heroAlive[seat] && G_.damage[seat] >= G_.maxHp[seat])) continue;
    }
    setPrompt(next, 'sg:tao', G_.promptReason);
    return;
  }
  if (G_.dyingEntity >= 0) {
    const seat = seatOfHero(G_.dyingEntity);
    G_.dyingEntity = -1;
    if (heroAlive[seat] && G_.damage[seat] >= G_.maxHp[seat]) commitDeath(seat);
    handleDeaths();
    if (G_.promptPlayer >= 0) return;
  }
  drainPending();
}

function drainPending(): void {
  let guard = 0;
  while (G_.pending.length > 0 && G_.promptPlayer < 0 && guard++ < 10000) {
    const e = G_.pending.shift();
    resolveEffect(e, 0);
  }
}

function resolveEffect(e: Eff, depth: i32): void {
  if (depth > 32) return;
  if (e.kind == E_MOVE) { moveCard(e.id, e.to); return; }
  if (e.kind == E_SPEND) { const seat = e.player; G_.actions[seat] -= e.amount; if (G_.actions[seat] < 0) G_.actions[seat] = 0; return; }
  if (e.kind == E_PROMPT) { setPromptPass(e.player, e.source == -2 ? 'sg:duelSha' : e.to, e.to, e.id, e.amount, e.source); return; }
  if (e.kind == E_DAMAGE) {
    const seat = seatOfHero(e.id);
    if (!heroAlive[seat]) return;
    G_.damage[seat] += e.amount;
    handleDeaths();
    return;
  }
  if (e.kind == E_HEAL) {
    const seat = seatOfHero(e.id);
    G_.damage[seat] -= e.amount; if (G_.damage[seat] < 0) G_.damage[seat] = 0;
    return;
  }
}

function applyEffects(list: Eff[]): void {
  for (let i = 0; i < list.length; i++) {
    resolveEffect(list[i], 0);
    if (G_.promptPlayer >= 0) {
      // stash the rest as pending (still resolve after the window closes)
      for (let j = i + 1; j < list.length; j++) G_.pending.push(list[j]);
      return;
    }
  }
}

// ---- behaviours ----
function mk(kind: i32): Eff { const e = new Eff(); e.kind = kind; return e; }

function canSha(seat: i32, actorId: i32, tKind: i32, tId: i32): i32 {
  const a = cardIdx(actorId); if (a == null || a!.loc != 'hand') return 1; // not in hand
  if (G_.actions[seat] < 1 && !hasUnlimitedSha(seat)) return 2;
  if (tKind == 0) return 3;
  const tSeat = tKind == 2 ? tId : seatOfHero(tId);
  if (tSeat < 0 || tSeat >= G_.n) return 4;
  if (tSeat == seat) return 5;
  if (!inRange(seat, tSeat)) return 6;
  return 0;
}

function runSha(seat: i32, actorId: i32, tKind: i32, tId: i32): Eff[] {
  const tSeat = tKind == 2 ? tId : seatOfHero(tId);
  const fx: Eff[] = [];
  let m = mk(E_MOVE); m.id = actorId; m.to = 'grave'; fx.push(m);
  if (!hasUnlimitedSha(seat)) { let sp = mk(E_SPEND); sp.player = seat; sp.amount = 1; fx.push(sp); }
  // openPrompt target with onPass damage
  let pr = mk(E_PROMPT); pr.player = tSeat; pr.to = 'sg:shan'; pr.id = heroIdOf(tSeat); pr.amount = 1; pr.source = heroIdOf(seat); fx.push(pr);
  return fx;
}

// perform() dispatch for an action. Returns 0 ok, else error code.
function perform(seat: i32, type: string, actorId: i32, tKind: i32, tId: i32, choice: i32): i32 {
  void choice;
  // resolve actor (card or hero)
  let actorOwner = -1; let actorIsCard = false;
  const ci = findIdx(actorId);
  if (ci >= 0) { actorOwner = G_.cards[ci].owner; actorIsCard = true; }
  else if (actorId >= 1 && actorId <= G_.n) { actorOwner = seatOfHero(actorId); }
  else return 20;
  if (actorOwner != seat) return 21;

  const inResponse = G_.promptPlayer >= 0 && G_.promptPlayer == seat;
  if (inResponse) {
    if (type != 'pass' && G_.promptAllow != '' && G_.promptAllow != type) return 22;
  } else if (type == 'pass') {
    return 23;
  } else if (G_.flowActor != seat) {
    return 24;
  }

  // 'pass' behaviour
  if (type == 'pass') {
    if (!(G_.promptPlayer >= 0 && G_.promptPlayer == seat)) return 25;
    const fx: Eff[] = [];
    if (G_.onPassAmount > 0) { let d = mk(E_DAMAGE); d.id = G_.onPassTarget; d.amount = G_.onPassAmount; d.source = G_.onPassSource; fx.push(d); }
    // inResponse close path
    G_.promptPlayer = -1; G_.promptAllow = '';
    applyEffects(fx);
    if (G_.promptPlayer < 0) closePrompt();
    return 0;
  }

  if (type == 'sg:sha') {
    const c = canSha(seat, actorId, tKind, tId); if (c != 0) return c;
    const fx = runSha(seat, actorId, tKind, tId);
    applyEffects(fx);
    if (G_.promptPlayer < 0) { /* no close needed for non-response */ }
    return 0;
  }
  if (type == 'sg:shan') {
    const a = cardIdx(actorId); if (a == null || a!.loc != 'hand') return 1;
    if (!(G_.promptPlayer >= 0 && G_.promptPlayer == seat)) return 26;
    const fx: Eff[] = []; let m = mk(E_MOVE); m.id = actorId; m.to = 'grave'; fx.push(m);
    G_.promptPlayer = -1;
    applyEffects(fx);
    if (G_.promptPlayer < 0) closePrompt();
    return 0;
  }
  if (type == 'sg:tao') {
    const a = cardIdx(actorId); if (a == null || a!.loc != 'hand') return 1;
    const inDying = G_.dyingEntity >= 0;
    if (!inDying) {
      if (G_.turnActive != seat) return 27;
      if (hpOf(seat) >= G_.maxHp[seat]) return 28;
    }
    const fx: Eff[] = [];
    if (inDying) {
      const seatD = seatOfHero(G_.dyingEntity);
      const maxHp = G_.maxHp[seatD];
      let amount = G_.damage[seatD] - (maxHp - 1); if (amount < 1) amount = 1;
      let h = mk(E_HEAL); h.id = G_.dyingEntity; h.amount = amount; h.source = actorId; fx.push(h);
    } else {
      let h = mk(E_HEAL); h.id = heroIdOf(seat); h.amount = 1; h.source = actorId; fx.push(h);
    }
    let m = mk(E_MOVE); m.id = actorId; m.to = 'grave'; fx.push(m);
    if (inResponse) {
      G_.promptPlayer = -1;
      applyEffects(fx);
      if (G_.promptPlayer < 0) closePrompt();
    } else applyEffects(fx);
    return 0;
  }
  if (type == 'sg:equip') {
    const a = cardIdx(actorId); if (a == null || a!.loc != 'hand') return 1;
    if (G_.turnActive != seat) return 27;
    // TS quirk: createSanguosha never stamps data.slot on equipment cards, so sg:equip ALWAYS fails.
    return 29;
    const slot = defSlot(a!.key);
    const fx: Eff[] = [];
    const old = equipIn(seat, slot);
    if (old >= 0) { let m = mk(E_MOVE); m.id = old; m.to = 'grave'; fx.push(m); }
    let m = mk(E_MOVE); m.id = actorId; m.to = 'equip'; fx.push(m);
    applyEffects(fx);
    return 0;
  }
  if (type == 'sg:duel') {
    const a = cardIdx(actorId); if (a == null || a!.loc != 'hand') return 1;
    if (G_.turnActive != seat) return 27;
    if (tKind == 0) return 3;
    const tSeat = tKind == 2 ? tId : seatOfHero(tId);
    if (tSeat == seat) return 5;
    G_.duelA = seat; G_.duelB = tSeat;
    const fx: Eff[] = []; let m = mk(E_MOVE); m.id = actorId; m.to = 'grave'; fx.push(m);
    let pr = mk(E_PROMPT); pr.player = tSeat; pr.to = 'sg:duelSha'; pr.id = heroIdOf(tSeat); pr.amount = 1; pr.source = heroIdOf(G_.duelA); fx.push(pr);
    applyEffects(fx);
    return 0;
  }
  if (type == 'sg:duelSha') {
    const a = cardIdx(actorId); if (a == null || a!.loc != 'hand') return 1;
    if (!(G_.promptPlayer >= 0 && G_.promptPlayer == seat)) return 30;
    const aP = G_.duelA; const bP = G_.duelB;
    const other = seat == aP ? bP : aP;
    G_.duelA = seat;
    const fx: Eff[] = []; let m = mk(E_MOVE); m.id = actorId; m.to = 'grave'; fx.push(m);
    let pr = mk(E_PROMPT); pr.player = other; pr.to = 'sg:duelSha'; pr.id = heroIdOf(other); pr.amount = 1; pr.source = heroIdOf(seat); fx.push(pr);
    G_.promptPlayer = -1;
    applyEffects(fx);
    if (G_.promptPlayer < 0) closePrompt();
    return 0;
  }
  return 31;
}

// ---- construction ----
export function create(seed: i32, seats: i32): i32 {
  inBump = 65536; rngState = seed >>> 0; resetGame(seats);
  heroAlive = [true, true, true, true];
  G_.identity = [0, 1, 2, 2]; // lord, loyalist, rebel, rebel (first `seats`)
  for (let s = 0; s < seats; s++) { G_.maxHp[s] = G_.identity[s] == 0 ? 5 : 4; G_.damage[s] = 0; G_.actions[s] = 0; }
  G_.deck = [[], [], [], []]; G_.hand = [[], [], [], []]; G_.equip = [[], [], [], []]; G_.grave = [];
  G_.cards = [];
  // heroes are ids 1..seats (created first in newGame)
  for (let i = 0; i < seats; i++) { const id = i + 1; const c = allocCard(); c.id = id; c.owner = i; c.key = 'hero'; c.kind = 'hero'; c.loc = 'hero'; G_.cards.push(c); }
  // deal each player's 12-card deck exactly like createSanguosha (3 rng calls per card, then shuffle)
  const deckSize = 12;
  for (let i = 0; i < seats; i++) {
    const ids: i32[] = [];
    for (let k = 0; k < deckSize; k++) {
      const key = POOL[randInt(POOL.length)];
      const suit = SUITS[randInt(4)];
      const rank = 1 + randInt(13);
      const id = 9_000_000 + i * 1000 + k;
      const c = allocCard(); c.id = id; c.owner = i; c.key = key; c.kind = defKind(key); c.suit = suit; c.rank = rank; c.loc = 'deck';
      G_.cards.push(c); ids.push(id);
    }
    for (let a = ids.length - 1; a > 0; a--) { const b = randInt(a + 1); const t = ids[a]; ids[a] = ids[b]; ids[b] = t; }
    G_.deck[i] = ids;
  }
  sgBeginTurn(0);
  return 1;
}

function heroIsAlive(p: i32): bool { return heroAlive[p] && hpOf(p) > 0; }
function nextAliveSeat(p: i32): i32 {
  for (let i = 1; i <= G_.n; i++) { const q = (p + i) % G_.n; if (heroIsAlive(q)) return q; }
  return p;
}
function checkDeckDraw(): void {
  if (G_.over != -2) return;
  for (let s = 0; s < G_.n; s++) if (heroIsAlive(s) && G_.deck[s].length > 0) return;
  G_.over = -1;
}
function sgBeginTurn(p: i32): void {
  G_.turnActive = p; G_.phase = 'play'; G_.actions[p] = 1; G_.flowActor = p;
  drawCards(p, 2);
  checkDeckDraw();
}

function sgEndTurn(): void {
  const p = G_.turnActive;
  const limit = hpOf(p);
  const snapshot: i32[] = G_.hand[p].slice(0);
  let over = snapshot.length - limit;
  for (let i = 0; i < over; i++) { const id = snapshot[i]; const e = mk(E_MOVE); e.id = id; e.to = 'grave'; resolveEffect(e, 0); }
  const next = nextAliveSeat(p);
  G_.turnNumber += 1;
  sgBeginTurn(next);
}

// ---- JSON helpers ----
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

export function intent(gid: i32, seat: i32, msgPtr: usize): i32 {
  inBump = 65536; // reset the input arena each call (host writes the message before calling)
  if (G_.over != -2) return 90;
  const raw = readStr(msgPtr);
  const topType = getStr(raw, 'type');
  if (topType == 'end') { if (G_.turnActive != seat) return 91; sgEndTurn(); return 0; }
  if (topType == 'pass') {
    if (G_.promptPlayer >= 0 && G_.promptPlayer == seat) return perform(seat, 'pass', heroIdOf(seat), 0, -1, -1);
    return 92;
  }
  if (topType == 'sg:sha' || topType == 'sg:duel') {
    const uid = getInt(raw, 'uid', -1);
    const target = getInt(raw, 'target', -1);
    return perform(seat, topType, uid, 2, target, -1);
  }
  if (topType == 'sg:tao' || topType == 'sg:shan' || topType == 'sg:duelSha') {
    const uid = getInt(raw, 'uid', -1);
    return perform(seat, topType, uid, 0, -1, -1);
  }
  if (topType == 'act') {
    // parse nested action object
    const ak = raw.indexOf('"action"'); if (ak < 0) return 93;
    const ob = raw.indexOf('{', ak); if (ob < 0) return 93;
    const cb = raw.indexOf('}', ob); if (cb < 0) return 93;
    const sub = raw.substring(ob, cb + 1);
    const type = getStr(sub, 'type');
    const actor = getInt(sub, 'actor', -1);
    let tKind = 0; let tId = -1;
    const tk = sub.indexOf('"target"');
    if (tk >= 0) {
      const tob = sub.indexOf('{', tk);
      if (tob >= 0) {
        const tcb = sub.indexOf('}', tob);
        if (tcb >= 0) {
          const tsub = sub.substring(tob, tcb + 1);
          const kindStr = getStr(tsub, 'kind');
          tId = getInt(tsub, 'id', -1);
          if (kindStr == 'entity') tKind = 1; else if (kindStr == 'player') tKind = 2; else tKind = 0;
        }
      }
    }
    const choice = getInt(sub, 'choice', -1);
    return perform(seat, type, actor, tKind, tId, choice);
  }
  return 94;
}

function identityName(i: i32): string { return i == 0 ? '主公' : i == 1 ? '忠臣' : '反贼'; }
function identityKey(i: i32): string { return i == 0 ? 'lord' : i == 1 ? 'loyalist' : 'rebel'; }

function cardUidsOfKind(seat: i32, kind: string): string {
  let out = '';
  const h = G_.hand[seat];
  for (let i = 0; i < h.length; i++) { const c = cardIdx(h[i]); if (c == null) continue; if (c!.kind == kind) { if (out.length) out += ','; out += c!.id.toString(); } }
  return out;
}
function allowLabel(allow: string): string {
  if (allow == 'sg:shan') return '出 闪';
  if (allow == 'sg:tao') return '出 桃';
  if (allow == 'sg:duelSha') return '出 杀';
  return allow;
}

/** Generic prompt DSL for the human seat: play-phase card actions + response windows + end turn. */
function promptJson(seat: i32): string {
  if (G_.over != -2) return 'null';
  if (G_.promptPlayer >= 0) {
    if (G_.promptPlayer != seat) return '{"yours":false,"text":"等待其他玩家响应","actions":[]}';
    const allow = G_.promptAllow;
    let uids = '';
    if (allow == 'sg:shan') uids = cardUidsOfKind(seat, 'shan');
    else if (allow == 'sg:tao') uids = cardUidsOfKind(seat, 'tao');
    else if (allow == 'sg:duelSha') uids = cardUidsOfKind(seat, 'sha');
    let out = '{"yours":true,"text":"' + allow + '","actions":[';
    if (uids.length > 0) out += '{"type":"' + allow + '","label":"' + allowLabel(allow) + '","select":{"from":"hand","min":1,"max":1},"choices":[' + uids + ']},';
    out += '{"type":"pass","label":"放弃"}]}';
    return out;
  }
  if (seat != G_.turnActive) return 'null';
  const sha = cardUidsOfKind(seat, 'sha');
  const tao = cardUidsOfKind(seat, 'tao');
  const duel = cardUidsOfKind(seat, 'trick');
  let tgts = '';
  let allOthers = '';
  for (let s = 0; s < G_.n; s++) {
    if (s == seat || !heroIsAlive(s)) continue;
    if (allOthers.length) allOthers += ',';
    allOthers += s.toString();
    if (inRange(seat, s)) { if (tgts.length) tgts += ','; tgts += s.toString(); }
  }
  let acts = '';
  if (sha.length > 0 && tgts.length > 0) acts += '{"type":"sg:sha","label":"杀","select":{"from":"hand","min":1,"max":1},"choices":[' + sha + '],"target":{"kind":"player","targets":[' + tgts + ']}}';
  if (duel.length > 0 && allOthers.length > 0) { if (acts.length) acts += ','; acts += '{"type":"sg:duel","label":"决斗","select":{"from":"hand","min":1,"max":1},"choices":[' + duel + '],"target":{"kind":"player","targets":[' + allOthers + ']}}'; }
  if (tao.length > 0 && hpOf(seat) < G_.maxHp[seat]) { if (acts.length) acts += ','; acts += '{"type":"sg:tao","label":"桃","select":{"from":"hand","min":1,"max":1},"choices":[' + tao + ']}'; }
  if (acts.length) acts += ',';
  acts += '{"type":"end","label":"结束回合"}';
  return '{"yours":true,"text":"出牌阶段","actions":[' + acts + ']}';
}

export function gview(gid: i32, seat: i32): usize {
  let out = '{"game":"sanguosha","title":"三国杀","you":' + seat.toString() + ',"seats":[';
  for (let s = 0; s < G_.n; s++) {
    if (s) out += ',';
    out += '{"seat":' + s.toString() + ',"name":"' + identityName(G_.identity[s]) + (s + 1).toString() + '","alive":' + (heroAlive[s] && hpOf(s) > 0 ? 'true' : 'false') + ',"status":["' + hpOf(s).toString() + '/' + G_.maxHp[s].toString() + '","' + identityName(G_.identity[s]) + '"],"handCount":' + G_.hand[s].length.toString() + ',"hand":[';
    if (s == seat) { for (let i = 0; i < G_.hand[s].length; i++) { const c = cardIdx(G_.hand[s][i])!; if (i) out += ','; out += '{"uid":' + c.id.toString() + ',"name":"' + defName(c.key) + '","kind":"' + c.kind + '","suit":"' + c.suit + '","rank":"' + c.rank.toString() + '"}'; } }
    out += '],"zones":{"装备":[';
    for (let i = 0; i < G_.equip[s].length; i++) { if (i) out += ','; const e = cardIdx(G_.equip[s][i])!; out += '{"uid":' + e.id.toString() + ',"name":"' + e.key + '"}'; }
    out += '],"英雄":[{"uid":' + (9000000 - s).toString() + ',"name":"' + identityName(G_.identity[s]) + '","rank":"' + hpOf(s).toString() + '/' + G_.maxHp[s].toString() + '"}]}}';
  }
  out += '],"table":[],"chips":["回合 ' + G_.turnNumber.toString() + '","阶段 ' + G_.phase + '"],"turn":{"actor":' + G_.turnActive.toString() + ',"step":"' + G_.phase + '","round":' + G_.turnNumber.toString() + '},"prompt":';
  out += promptJson(seat);
  out += ',"over":';
  out += G_.over == -2 ? 'null' : '{"winner":' + (G_.over == -1 ? '-1' : G_.over.toString()) + ',"text":"done"}';
  // rich internal state for parity
  out += ',"x":{"turnActive":' + G_.turnActive.toString() + ',"turnNumber":' + G_.turnNumber.toString() + ',"phase":"' + G_.phase + '","over":' + G_.over.toString() + ',"promptPlayer":' + G_.promptPlayer.toString() + ',"promptAllow":"' + G_.promptAllow + '","dying":' + G_.dyingEntity.toString();
  out += ',"alive":['; for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += heroAlive[s] ? '1' : '0'; }
  out += '],"hp":['; for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += hpOf(s).toString(); }
  out += '],"damage":['; for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += G_.damage[s].toString(); }
  out += '],"actions":['; for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += G_.actions[s].toString(); }
  out += '],"identity":['; for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += G_.identity[s].toString(); }
  out += '],"handCounts":['; for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += G_.hand[s].length.toString(); }
  out += '],"deckCounts":['; for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += G_.deck[s].length.toString(); }
  out += '],"hands":['; for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += '['; const h = G_.hand[s]; for (let i = 0; i < h.length; i++) { if (i) out += ','; out += h[i].toString(); } out += ']'; }
  out += '],"equips":['; for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += '['; const e2 = G_.equip[s]; for (let i = 0; i < e2.length; i++) { if (i) out += ','; out += e2[i].toString(); } out += ']'; }
  out += '],"deckTop":['; for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += (G_.deck[s].length > 0 ? G_.deck[s][0].toString() : '-1'); }
  out += '],"duelA":' + G_.duelA.toString() + ',"duelB":' + G_.duelB.toString();
  out += '}}';
  return putStr(out);
}
