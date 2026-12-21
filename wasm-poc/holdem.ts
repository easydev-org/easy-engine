// P1 — 德州扑克 Texas Hold'em FULL ROUND as one .wasm (AssemblyScript). Mirrors the TS module exactly:
// 52-card build + Fisher-Yates (ids match), 2 hole cards, blinds 5/10, preflop..river betting (fold/call/raise
// +10), street advancement (acted && matched), side pots at showdown, evalHand best-5-of-7, winner projection.
// ABI: create(seed,seats) / intent(gid,seat,msg) / gview(gid,seat).
let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump += len; return p; }
class Ret { data: StaticArray<u8> = new StaticArray<u8>(262144); }
const RET = new Ret();
function putStr(s: string): usize { const b = String.UTF8.encode(s, false); const len = b.byteLength; const p = changetype<usize>(RET.data); store<u32>(p, len); memory.copy(p + 4, changetype<usize>(b), len); return p; }
function readStr(ptr: usize): string { const len = load<u32>(ptr); const b = new Uint8Array(len); memory.copy(changetype<usize>(b.buffer), ptr + 4, len); return String.UTF8.decode(b.buffer); }

let rngState: u32 = 0;
function nextRng(): f64 { rngState = rngState + 0x6d2b79f5; let t = rngState; t = (t ^ (t >>> 15)) * (t | 1); t = t ^ (t + ((t ^ (t >>> 7)) * (t | 61))); return <f64>((t ^ (t >>> 14)) >>> 0) / 4294967296.0; }
function randInt(n: i32): i32 { return <i32>Math.floor(nextRng() * <f64>n); }

const RANKV: i32[] = [2,3,4,5,6,7,8,9,10,11,12,13,14];
const RANKN: string[] = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
const SUITN: string[] = ['s','h','c','d'];

class G {
  n: i32 = 2;
  cardV: i32[] = []; cardS: i32[] = [];
  shoe: i32[] = [];
  hands: i32[][] = []; board: i32[] = [];
  chips: i32[] = []; fold: i32[] = []; bet: i32[] = []; contrib: i32[] = []; acted: i32[] = [];
  pot: i32 = 0; streetN: i32 = 0; currentBet: i32 = 0; dealer: i32 = 0; bigBlind: i32 = 0; actor: i32 = 0;
  over: i32 = -2; // -2 none, -1 draw, else seat
}
let G_ = new G();

function dealBoard(): void { if (G_.shoe.length == 0) return; const id = G_.shoe.pop(); G_.board.push(id); }
function nextActor(from: i32): i32 { let a = (from + 1) % G_.n; let guard = 0; while (G_.fold[a] == 1 && guard++ < G_.n) a = (a + 1) % G_.n; return a; }
function aliveCount(): i32 { let c = 0; for (let i = 0; i < G_.n; i++) if (G_.fold[i] == 0) c++; return c; }
function aliveSeat0(): i32 { for (let i = 0; i < G_.n; i++) if (G_.fold[i] == 0) return i; return 0; }

// ---- evalHand (mirror of TS) -> comparison key array ----
function sortDesc(a: i32[]): void { for (let i = 1; i < a.length; i++) { const x = a[i]; let j = i - 1; while (j >= 0 && a[j] < x) { a[j + 1] = a[j]; j--; } a[j + 1] = x; } }
function hasVal(a: i32[], v: i32): bool { for (let i = 0; i < a.length; i++) if (a[i] == v) return true; return false; }
function uniqDesc(a: i32[]): i32[] { const s = a.slice(0); sortDesc(s); const o: i32[] = []; for (let i = 0; i < s.length; i++) if (i == 0 || s[i] != s[i - 1]) o.push(s[i]); return o; }
function straightHigh(arr: i32[]): i32 {
  const s = uniqDesc(arr); let run = 1;
  for (let i = 1; i < s.length; i++) { if (s[i] == s[i - 1] - 1) run++; else run = 1; if (run >= 5) return s[i - 1]; }
  if (hasVal(s, 14) && hasVal(s, 5) && hasVal(s, 4) && hasVal(s, 3) && hasVal(s, 2)) return 5;
  return 0;
}
function evalHand(vsIn: i32[], ssIn: i32[]): i32[] {
  const vs = vsIn.slice(0); sortDesc(vs);
  // flush: any suit with >=5 cards
  let flush: i32[] | null = null;
  for (let s = 0; s < 4; s++) { const sc: i32[] = []; for (let i = 0; i < vsIn.length; i++) if (ssIn[i] == s) sc.push(vsIn[i]); if (sc.length >= 5) { sortDesc(sc); flush = sc; } }
  const uniq = uniqDesc(vs);
  const sf = flush != null ? straightHigh(flush!) : 0;
  if (sf != 0) { const r: i32[] = [8, sf]; return r; }
  const vals = uniqDesc(vs); const cnts: i32[] = [];
  for (let i = 0; i < vals.length; i++) { let c = 0; for (let j = 0; j < vs.length; j++) if (vs[j] == vals[i]) c++; cnts.push(c); }
  const idx: i32[] = []; for (let i = 0; i < vals.length; i++) idx.push(i);
  for (let i = 1; i < idx.length; i++) { const x = idx[i]; let j = i - 1; while (j >= 0 && (cnts[idx[j]] < cnts[x] || (cnts[idx[j]] == cnts[x] && vals[idx[j]] < vals[x]))) { idx[j + 1] = idx[j]; j--; } idx[j + 1] = x; }
  const sh = straightHigh(vs); if (sh != 0) { const r: i32[] = [4, sh]; return r; }
  if (flush != null) { const r: i32[] = [5, flush![0], flush![1], flush![2], flush![3], flush![4]]; return r; }
  let quadV = -1; for (let i = 0; i < idx.length; i++) if (cnts[idx[i]] == 4) { quadV = vals[idx[i]]; break; }
  if (quadV >= 0) { let kick = 0; for (let i = 0; i < idx.length; i++) if (vals[idx[i]] != quadV) { kick = vals[idx[i]]; break; } const r: i32[] = [7, quadV, kick]; return r; }
  const trips: i32[] = []; const pairs: i32[] = [];
  for (let i = 0; i < idx.length; i++) { if (cnts[idx[i]] == 3) trips.push(vals[idx[i]]); else if (cnts[idx[i]] == 2) pairs.push(vals[idx[i]]); }
  if (trips.length >= 2) { const r: i32[] = [6, trips[0], trips[1]]; return r; }
  if (trips.length == 1 && pairs.length >= 1) { const r: i32[] = [6, trips[0], pairs[0]]; return r; }
  if (pairs.length >= 2) { let k = 0; for (let i = 0; i < uniq.length; i++) if (uniq[i] != pairs[0] && uniq[i] != pairs[1]) { k = uniq[i]; break; } const r: i32[] = [2, pairs[0], pairs[1], k]; return r; }
  if (trips.length == 1) { const rest: i32[] = []; for (let i = 0; i < uniq.length && rest.length < 2; i++) if (uniq[i] != trips[0]) rest.push(uniq[i]); const r: i32[] = [3, trips[0], rest.length > 0 ? rest[0] : 0, rest.length > 1 ? rest[1] : 0]; return r; }
  if (pairs.length == 1) { const rest: i32[] = []; for (let i = 0; i < uniq.length && rest.length < 3; i++) if (uniq[i] != pairs[0]) rest.push(uniq[i]); const r: i32[] = [1, pairs[0], rest.length > 0 ? rest[0] : 0, rest.length > 1 ? rest[1] : 0, rest.length > 2 ? rest[2] : 0]; return r; }
  const hi: i32[] = [0]; for (let i = 0; i < uniq.length && i < 5; i++) hi.push(uniq[i]); return hi;
}
function cmpScore(a: i32[], b: i32[]): i32 { const m = a.length > b.length ? a.length : b.length; for (let i = 0; i < m; i++) { const av = i < a.length ? a[i] : 0; const bv = i < b.length ? b[i] : 0; const d = av - bv; if (d != 0) return d; } return 0; }

function showdown(): void {
  // build each seat's 7-card hand (hole + board)
  const scoreIdx: i32[][] = [];
  for (let seat = 0; seat < G_.n; seat++) {
    if (G_.fold[seat] == 1) { const neg: i32[] = [-1]; scoreIdx.push(neg); continue; }
    const ids: i32[] = [];
    for (let i = 0; i < G_.hands[seat].length; i++) ids.push(G_.hands[seat][i]);
    for (let i = 0; i < G_.board.length; i++) ids.push(G_.board[i]);
    const vs: i32[] = []; const ss: i32[] = [];
    for (let i = 0; i < ids.length; i++) { vs.push(G_.cardV[ids[i]]); ss.push(G_.cardS[ids[i]]); }
    scoreIdx.push(evalHand(vs, ss));
  }
  // distinct contribution levels >0 sorted asc
  const levels: i32[] = [];
  for (let s = 0; s < G_.n; s++) { const c = G_.contrib[s]; if (c > 0) { let found = false; for (let i = 0; i < levels.length; i++) if (levels[i] == c) { found = true; break; } if (!found) levels.push(c); } }
  for (let i = 1; i < levels.length; i++) { const x = levels[i]; let j = i - 1; while (j >= 0 && levels[j] > x) { levels[j + 1] = levels[j]; j--; } levels[j + 1] = x; }
  const winAmt: i32[] = []; for (let s = 0; s < G_.n; s++) winAmt.push(0);
  let prev = 0;
  for (let li = 0; li < levels.length; li++) {
    const level = levels[li];
    let contributors = 0; for (let s = 0; s < G_.n; s++) if (G_.contrib[s] >= level) contributors++;
    const slice = (level - prev) * contributors;
    // eligible winner
    let win = -1;
    for (let s = 0; s < G_.n; s++) {
      if (G_.contrib[s] >= level && G_.fold[s] == 0) { if (win < 0) win = s; else if (cmpScore(scoreIdx[s], scoreIdx[win]) > 0) win = s; }
    }
    if (win >= 0 && slice > 0) winAmt[win] += slice;
    prev = level;
  }
  for (let s = 0; s < G_.n; s++) G_.chips[s] += winAmt[s];
  let best = -1, bestAmt = 0;
  for (let s = 0; s < G_.n; s++) if (winAmt[s] > bestAmt) { bestAmt = winAmt[s]; best = s; }
  if (best < 0) {
    const refScore = scoreIdx[0];
    for (let s = 0; s < G_.n; s++) { if (scoreIdx[s][0] >= 0 && cmpScore(scoreIdx[s], refScore) >= 0) best = s; }
  }
  G_.over = best; // -1 => draw
}

function street(): void {
  const st = G_.streetN;
  if (st == 0) { dealBoard(); dealBoard(); dealBoard(); G_.streetN = 1; }
  else if (st == 1) { dealBoard(); G_.streetN = 2; }
  else if (st == 2) { dealBoard(); G_.streetN = 3; }
  else { showdown(); return; }
  G_.currentBet = 0;
  for (let s = 0; s < G_.n; s++) { G_.bet[s] = 0; G_.acted[s] = 0; }
  G_.actor = nextActor(G_.dealer);
}

function postBlind(seat: i32, amount: i32): void {
  const pay = G_.chips[seat] < amount ? G_.chips[seat] : amount;
  G_.chips[seat] -= pay; G_.pot += pay; G_.bet[seat] += pay; G_.contrib[seat] += pay;
}

export function create(seed: i32, seats: i32): i32 {
  inBump = 65536; rngState = seed >>> 0; G_ = new G(); G_.n = seats;
  // TS creates `seats` heroes first (ids 1..seats), then 52 cards (ids seats+1..seats+52)
  const v: i32[] = []; const s: i32[] = []; const ids: i32[] = [];
  let nid = seats + 1;
  for (let si = 0; si < 4; si++) for (let ri = 0; ri < 13; ri++) { v.push(RANKV[ri]); s.push(si); ids.push(nid); nid++; }
  for (let i = v.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    const tv = v[i]; v[i] = v[j]; v[j] = tv;
    const ts = s[i]; s[i] = s[j]; s[j] = ts;
    const ti = ids[i]; ids[i] = ids[j]; ids[j] = ti;
  }
  G_.cardV = []; G_.cardS = [];
  for (let i = 0; i <= seats + 52; i++) { G_.cardV.push(0); G_.cardS.push(0); }
  for (let i = 0; i < v.length; i++) { G_.cardV[ids[i]] = v[i]; G_.cardS[ids[i]] = s[i]; }
  G_.shoe = []; for (let i = 0; i < ids.length; i++) G_.shoe.push(ids[i]);
  G_.hands = []; for (let i = 0; i < seats; i++) G_.hands.push([]);
  G_.board = [];
  G_.chips = []; G_.fold = []; G_.bet = []; G_.contrib = []; G_.acted = [];
  for (let i = 0; i < seats; i++) { G_.chips.push(100); G_.fold.push(0); G_.bet.push(0); G_.contrib.push(0); G_.acted.push(0); }
  G_.pot = 0; G_.streetN = 0; G_.currentBet = 0; G_.dealer = 0; G_.over = -2;
  // deal 2 hole each
  for (let i = 0; i < seats; i++) for (let k = 0; k < 2; k++) { const id = G_.shoe.pop(); G_.hands[i].push(id); }
  const sb = (G_.dealer + 1) % seats; const bb = (G_.dealer + 2) % seats;
  postBlind(sb, 5); postBlind(bb, 10);
  G_.currentBet = 10; G_.bigBlind = bb; G_.actor = (bb + 1) % seats;
  return 1;
}

function getStr(raw: string, key: string): string {
  const k = raw.indexOf('"' + key + '"'); if (k < 0) return '';
  const c = raw.indexOf(':', k); if (c < 0) return '';
  const q1 = raw.indexOf('"', c); if (q1 < 0) return '';
  const q2 = raw.indexOf('"', q1 + 1); if (q2 < 0) return '';
  return raw.substring(q1 + 1, q2);
}

export function intent(gid: i32, seat: i32, msgPtr: usize): i32 {
  inBump = 65536; // reset input arena (host writes the next message at 65536)
  if (G_.over != -2) return 9;
  if (G_.actor != seat) return 1;
  if (G_.fold[seat] == 1) return 2;
  const raw = readStr(msgPtr); const type = getStr(raw, 'type');
  if (type == 'fold') { G_.fold[seat] = 1; }
  else if (type == 'call') { let toCall = G_.currentBet - G_.bet[seat]; if (toCall > G_.chips[seat]) toCall = G_.chips[seat]; G_.chips[seat] -= toCall; G_.pot += toCall; G_.bet[seat] += toCall; G_.contrib[seat] += toCall; }
  else if (type == 'raise') {
    for (let s = 0; s < G_.n; s++) G_.acted[s] = 0;
    G_.acted[seat] = 1;
    const target = G_.currentBet + 10; let add = target - G_.bet[seat]; if (add > G_.chips[seat]) add = G_.chips[seat];
    G_.chips[seat] -= add; G_.pot += add; G_.bet[seat] += add; if (G_.bet[seat] > G_.currentBet) G_.currentBet = G_.bet[seat]; G_.contrib[seat] += add;
  }
  else return 5;
  if (aliveCount() == 1) { G_.over = aliveSeat0(); return 0; }
  G_.acted[seat] = 1;
  let allMatched = true; let allActed = true;
  for (let s = 0; s < G_.n; s++) {
    if (G_.fold[s] == 1) continue;
    if (!(G_.chips[s] == 0 || G_.bet[s] >= G_.currentBet)) allMatched = false;
    if (G_.acted[s] != 1) allActed = false;
  }
  if (aliveCount() <= 1) { G_.over = aliveSeat0(); return 0; }
  if (allActed && allMatched) { street(); }
  else G_.actor = nextActor(seat);
  return 0;
}

function rankNameOf(id: i32): string { const v = G_.cardV[id]; for (let i = 0; i < 13; i++) if (RANKV[i] == v) return RANKN[i]; return '?'; }

export function gview(gid: i32, seat: i32): usize {
  let out = '{"game":"holdem","title":"德州扑克","you":' + seat.toString() + ',"seats":[';
  for (let s = 0; s < G_.n; s++) {
    if (s) out += ',';
    out += '{"seat":' + s.toString() + ',"name":"P' + (s + 1).toString() + '","alive":' + (G_.fold[s] == 0 ? 'true' : 'false') + ',"status":["筹码 ' + G_.chips[s].toString() + '"],"handCount":' + G_.hands[s].length.toString() + ',"hand":[';
    if (s == seat) { for (let i = 0; i < G_.hands[s].length; i++) { if (i) out += ','; const id = G_.hands[s][i]; out += '{"uid":' + id.toString() + ',"rank":"' + rankNameOf(id) + '","suit":"' + SUITN[G_.cardS[id]] + '","v":' + G_.cardV[id].toString() + '}'; } }
    out += ']}';
  }
  out += '],"table":[';
  for (let i = 0; i < G_.board.length; i++) { if (i) out += ','; const id = G_.board[i]; out += '{"uid":' + id.toString() + ',"rank":"' + rankNameOf(id) + '","suit":"' + SUITN[G_.cardS[id]] + '"}'; }
  out += '],"chips":["街 ' + G_.streetN.toString() + '","底池 ' + G_.pot.toString() + '"],"turn":{"actor":' + (G_.over == -2 ? G_.actor.toString() : 'null') + ',"step":"' + G_.streetN.toString() + '","round":' + (G_.streetN + 1).toString() + '},"prompt":' + (G_.over == -2 && seat >= 0 && G_.actor == seat && G_.fold[seat] == 0 ? '{"yours":true,"text":"跟注 / 加注 / 弃牌","actions":[{"type":"fold","label":"弃牌"},{"type":"call","label":"跟注"},{"type":"raise","label":"加注"}]}' : 'null') + ',"over":';
  out += G_.over == -2 ? 'null' : '{"winner":' + (G_.over == -1 ? '-1' : G_.over.toString()) + ',"text":"done"}';
  out += ',"x":{"pot":' + G_.pot.toString() + ',"street":' + G_.streetN.toString() + ',"currentBet":' + G_.currentBet.toString() + ',"chips":[';
  for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += G_.chips[s].toString(); }
  out += '],"fold":[';
  for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += G_.fold[s].toString(); }
  out += '],"bet":[';
  for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += G_.bet[s].toString(); }
  out += '],"contrib":[';
  for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += G_.contrib[s].toString(); }
  out += '],"dealer":' + G_.dealer.toString() + ',"over":' + G_.over.toString() + '}';
  out += '}';
  return putStr(out);
}
