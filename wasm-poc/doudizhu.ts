// P1 — 斗地主 full round as one .wasm (AssemblyScript). Uses the parity-proven 牌型 engine (classify/beats)
// and mirrors the TS module's build/bidding/play/spring/scoring exactly, so a whole game can be driven.
// ABI: create(seed,seats=3) / intent(gid,seat,msg) / gview(gid,seat).
// msg: {"type":"bid","value":0..3} | {"type":"bid1"}.. | {"type":"pass"} | {"type":"play","uids":[..]}
let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump += len; return p; }
class Ret { data: StaticArray<u8> = new StaticArray<u8>(262144); }
const RET = new Ret();
function putStr(s: string): usize { const b = String.UTF8.encode(s, false); const len = b.byteLength; const p = changetype<usize>(RET.data); store<u32>(p, len); memory.copy(p + 4, changetype<usize>(b), len); return p; }
function readStr(ptr: usize): string { const len = load<u32>(ptr); const b = new Uint8Array(len); memory.copy(changetype<usize>(b.buffer), ptr + 4, len); return String.UTF8.decode(b.buffer); }

let rngState: u32 = 0;
function nextRng(): f64 { rngState = rngState + 0x6d2b79f5; let t = rngState; t = (t ^ (t >>> 15)) * (t | 1); t = t ^ (t + ((t ^ (t >>> 7)) * (t | 61))); return <f64>((t ^ (t >>> 14)) >>> 0) / 4294967296.0; }
function randInt(n: i32): i32 { return <i32>Math.floor(nextRng() * <f64>n); }

const DDZ_SUITS: string[] = ['♠','♥','♣','♦'];
const RANKS: string[] = ['3','4','5','6','7','8','9','10','J','Q','K','A','2','小王','大王'];
const VALS: i32[] = [3,4,5,6,7,8,9,10,11,12,13,14,15,16,17];

class Play { type: string = ''; rank: i32 = 0; len: i32 = 0; size: i32 = 0; ok: bool = false; }
class G {
  hands: i32[][] = [];        // seat -> uids
  cardV: i32[] = [];          // uid -> value
  cardR: i32[] = [];          // uid -> rank index
  bottom: i32[] = [];         // 3 bottom uids
  discard: i32[] = [];        // played uids (shared.bottom in TS)
  actor: i32 = 0; phase: i32 = 0; // 0 bidding, 1 playing
  bid0: i32 = -1; bid1: i32 = -1; bid2: i32 = -1; highBid: i32 = 0; landlord: i32 = -1;
  lastPlayType: string = ''; lastRank: i32 = 0; lastLen: i32 = 0; hasLast: i32 = 0; passCount: i32 = 0;
  base: i32 = 1; multiplier: i32 = 1; score: i32 = 0; plays0: i32 = 0; plays1: i32 = 0; plays2: i32 = 0;
  over: i32 = -2; // -2 none, -1 draw, else seat
}
let G_ = new G();

function handLen(seat: i32): i32 { return G_.hands[seat].length; }
function removeUid(seat: i32, uid: i32): void { const h = G_.hands[seat]; const o: i32[] = []; for (let i = 0; i < h.length; i++) if (h[i] != uid) o.push(h[i]); G_.hands[seat] = o; }

// ---- classify (mirror of TS, parity-proven) ----
function classify(valsIn: i32[]): Play {
  const p = new Play();
  const vals = valsIn.slice(0);
  for (let i = 1; i < vals.length; i++) { const x = vals[i]; let j = i - 1; while (j >= 0 && vals[j] > x) { vals[j + 1] = vals[j]; j--; } vals[j + 1] = x; }
  const n = vals.length; if (n == 0) return p;
  const uniq: i32[] = []; const cnt: i32[] = [];
  for (let i = 0; i < n; i++) { let f = -1; for (let j = 0; j < uniq.length; j++) if (uniq[j] == vals[i]) { f = j; break; } if (f < 0) { uniq.push(vals[i]); cnt.push(1); } else cnt[f]++; }
  const idx: i32[] = []; for (let i = 0; i < uniq.length; i++) idx.push(i);
  for (let i = 1; i < idx.length; i++) { const x = idx[i]; let j = i - 1; while (j >= 0 && (cnt[idx[j]] < cnt[x] || (cnt[idx[j]] == cnt[x] && uniq[idx[j]] > uniq[x]))) { idx[j + 1] = idx[j]; j--; } idx[j + 1] = x; }
  const maxCount = cnt[idx[0]];
  if (n == 1) { p.type = 'single'; p.rank = vals[0]; p.len = 1; p.size = 1; p.ok = true; return p; }
  if (n == 2 && maxCount == 2) { p.type = 'pair'; p.rank = uniq[idx[0]]; p.len = 1; p.size = 2; p.ok = true; return p; }
  if (n == 3 && maxCount == 3) { p.type = 'triple'; p.rank = uniq[idx[0]]; p.len = 1; p.size = 3; p.ok = true; return p; }
  if (n == 4 && maxCount == 4) { p.type = 'bomb'; p.rank = uniq[idx[0]]; p.len = 1; p.size = 4; p.ok = true; return p; }
  if (n == 2 && vals[0] == 16 && vals[1] == 17) { p.type = 'rocket'; p.rank = 99; p.len = 1; p.size = 2; p.ok = true; return p; }
  if (n == 4 && maxCount == 3) { p.type = 'triple1'; p.rank = uniq[idx[0]]; p.len = 1; p.size = 4; p.ok = true; return p; }
  if (n == 5 && maxCount == 3 && cnt[idx[1]] == 2) { p.type = 'triple2'; p.rank = uniq[idx[0]]; p.len = 1; p.size = 5; p.ok = true; return p; }
  if (n >= 5 && maxCount == 1 && vals[n - 1] <= 14 && vals[n - 1] - vals[0] == n - 1) { p.type = 'straight'; p.rank = vals[n - 1]; p.len = n; p.size = n; p.ok = true; return p; }
  { let allTwo = true; for (let i = 0; i < idx.length; i++) if (cnt[i] != 2) allTwo = false;
    if (n >= 6 && n % 2 == 0 && allTwo) {
      const rs: i32[] = []; for (let i = 0; i < idx.length; i++) rs.push(uniq[idx[i]]);
      for (let i = 1; i < rs.length; i++) { const x = rs[i]; let j = i - 1; while (j >= 0 && rs[j] > x) { rs[j + 1] = rs[j]; j--; } rs[j + 1] = x; }
      if (rs.length >= 3 && rs[rs.length - 1] <= 14 && rs[rs.length - 1] - rs[0] == rs.length - 1) { p.type = 'pairstraight'; p.rank = rs[rs.length - 1]; p.len = rs.length; p.size = n; p.ok = true; return p; }
    } }
  let quad = -1; for (let i = 0; i < idx.length; i++) if (cnt[idx[i]] == 4) { quad = uniq[idx[i]]; break; }
  if (quad >= 0) {
    const rest: i32[] = []; for (let i = 0; i < vals.length; i++) if (vals[i] != quad) rest.push(vals[i]);
    if (n == 6 && rest.length == 2) { p.type = 'four2single'; p.rank = quad; p.len = 1; p.size = 6; p.ok = true; return p; }
    if (n == 8 && rest.length == 4) { const rc: i32[] = []; const rn: i32[] = []; for (let i = 0; i < rest.length; i++) { let f = -1; for (let j = 0; j < rn.length; j++) if (rn[j] == rest[i]) { f = j; break; } if (f < 0) { rn.push(rest[i]); rc.push(1); } else rc[f]++; } if (rn.length == 2 && rc[0] == 2 && rc[1] == 2) { p.type = 'four2pair'; p.rank = quad; p.len = 1; p.size = 8; p.ok = true; return p; } }
  }
  { const triples: i32[] = []; for (let i = 0; i < idx.length; i++) if (cnt[idx[i]] >= 3) triples.push(uniq[idx[i]]);
    for (let i = 1; i < triples.length; i++) { const x = triples[i]; let j = i - 1; while (j >= 0 && triples[j] > x) { triples[j + 1] = triples[j]; j--; } triples[j + 1] = x; }
    let bestStart = -1, bestLen = 0, runStart = -1, runLen = 0, prev = -999;
    for (let i = 0; i < triples.length; i++) { const t = triples[i]; if (t > 14) { runLen = 0; continue; } if (runLen > 0 && t == prev + 1) runLen++; else { runLen = 1; runStart = i; } prev = t; if (runLen > bestLen) { bestLen = runLen; bestStart = runStart; } }
    if (bestLen >= 2) {
      const runVals: i32[] = [];
      for (let i = 0; i < bestLen; i++) runVals.push(triples[bestStart + i]);
      const core = bestLen * 3; const topRank = runVals[bestLen - 1];
      const wings: i32[] = [];
      for (let i = 0; i < vals.length; i++) { let inR = false; for (let k = 0; k < runVals.length; k++) if (runVals[k] == vals[i]) { inR = true; break; } if (!inR) wings.push(vals[i]); }
      if (n == core) { p.type = 'airplane'; p.rank = topRank; p.len = bestLen; p.size = n; p.ok = true; return p; }
      if (n == core + bestLen && wings.length == bestLen) { p.type = 'airplane1'; p.rank = topRank; p.len = bestLen; p.size = n; p.ok = true; return p; }
      if (n == core + bestLen * 2 && wings.length == bestLen * 2) { let ok = true; for (let i = 0; i < wings.length; i += 2) if (wings[i] != wings[i + 1]) { ok = false; break; } if (ok) { p.type = 'airplane2'; p.rank = topRank; p.len = bestLen; p.size = n; p.ok = true; return p; } }
    } }
  return p;
}
function beatsPl(a: Play, b: Play): bool {
  if (!a.ok) return false;
  if (!b.ok) return true;
  if (a.type == 'rocket') return true;
  if (b.type == 'rocket') return false;
  if (a.type == 'bomb' && b.type != 'bomb') return true;
  if (b.type == 'bomb' && a.type != 'bomb') return false;
  if (a.type != b.type || a.len != b.len) return false;
  return a.rank > b.rank;
}

function drawHand(seat: i32): i32 { if (G_.hands[seat].length == 0) return -1; return G_.hands[seat][0]; }

export function create(seed: i32, seats: i32): i32 {
  inBump = 65536; rngState = seed >>> 0; G_ = new G();
  // TS creates 3 heroes first (ids 1..3), then cards get ids 4..57 (rank ascending, 4 copies, 1 joker)
  const v: i32[] = []; const r: i32[] = []; const ids: i32[] = [];
  for (let ri = 0; ri < 15; ri++) { const copies = ri >= 13 ? 1 : 4; for (let c = 0; c < copies; c++) { v.push(VALS[ri]); r.push(ri); ids.push(ids.length + 4); } }
  // shuffle (Fisher-Yates, mulberry32) exactly like state.shuffle — permute ids/v/r together
  for (let i = v.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    const tv = v[i]; v[i] = v[j]; v[j] = tv;
    const tr = r[i]; r[i] = r[j]; r[j] = tr;
    const ti = ids[i]; ids[i] = ids[j]; ids[j] = ti;
  }
  // uids match TS: nextId starts at 1, entities created in rank order (id = position + 1)
  const cv: i32[] = []; const cr: i32[] = [];
  for (let i = 0; i <= 57; i++) { cv.push(0); cr.push(0); }
  for (let i = 0; i < v.length; i++) { cv[ids[i]] = v[i]; cr[ids[i]] = r[i]; }
  G_.cardV = cv; G_.cardR = cr;
  G_.hands = [[], [], []];
  const shoe: i32[] = []; for (let i = 0; i < ids.length; i++) shoe.push(ids[i]);
  for (let s = 0; s < 3; s++) for (let k = 0; k < 17; k++) G_.hands[s].push(shoe.pop());
  for (let k = 0; k < 3; k++) G_.bottom.push(shoe.pop());
  G_.discard = [];
  G_.actor = 0; G_.phase = 0; G_.bid0 = -1; G_.bid1 = -1; G_.bid2 = -1; G_.highBid = 0; G_.landlord = -1;
  G_.lastPlayType = ''; G_.lastRank = 0; G_.lastLen = 0; G_.hasLast = 0; G_.passCount = 0;
  G_.base = 1; G_.multiplier = 1; G_.score = 0; G_.plays0 = 0; G_.plays1 = 0; G_.plays2 = 0; G_.over = -2;
  return 1;
}

// --- tiny JSON field helpers ---
function getInt(raw: string, key: string, def: i32): i32 {
  const k = raw.indexOf('"' + key + '"'); if (k < 0) return def;
  const c = raw.indexOf(':', k); if (c < 0) return def;
  let e = c + 1; while (e < raw.length && raw.charCodeAt(e) == 32) e++;
  let neg = false; if (e < raw.length && raw.charCodeAt(e) == 45) { neg = true; e++; }
  let n = ''; while (e < raw.length) { const ch = raw.charCodeAt(e); if (ch >= 48 && ch <= 57) { n += raw.charAt(e); e++; } else break; }
  if (!n.length) return def; const val = I32.parseInt(n); return neg ? -val : val;
}
function getStr(raw: string, key: string): string {
  const k = raw.indexOf('"' + key + '"'); if (k < 0) return '';
  const c = raw.indexOf(':', k); if (c < 0) return '';
  const q1 = raw.indexOf('"', c); if (q1 < 0) return '';
  const q2 = raw.indexOf('"', q1 + 1); if (q2 < 0) return '';
  return raw.substring(q1 + 1, q2);
}
function getIntArray(raw: string, key: string): i32[] {
  const out: i32[] = [];
  const k = raw.indexOf('"' + key + '"'); if (k < 0) return out;
  const lb = raw.indexOf('[', k); if (lb < 0) return out;
  const rb = raw.indexOf(']', lb); if (rb < 0) return out;
  let i = lb + 1;
  while (i < rb) {
    while (i < rb && (raw.charCodeAt(i) == 44 || raw.charCodeAt(i) == 32)) i++;
    let n = ''; while (i < rb && raw.charCodeAt(i) >= 48 && raw.charCodeAt(i) <= 57) { n += raw.charAt(i); i++; }
    if (n.length) out.push(I32.parseInt(n));
  }
  return out;
}

function doBid(seat: i32, bid: i32): i32 {
  if (bid < 0 || bid > 3) return 2;
  if (bid > 0 && bid <= G_.highBid) return 3;
  if (seat == 0) G_.bid0 = bid; else if (seat == 1) G_.bid1 = bid; else G_.bid2 = bid;
  if (bid > G_.highBid) { G_.highBid = bid; G_.landlord = seat; }
  const allBid = G_.bid0 >= 0 && G_.bid1 >= 0 && G_.bid2 >= 0;
  if (bid == 3 || allBid) {
    if (G_.landlord < 0) return 4; // all passed
    const ll = G_.landlord;
    for (let i = 0; i < G_.bottom.length; i++) G_.hands[ll].push(G_.bottom[i]);
    G_.bottom = [];
    G_.phase = 1; G_.actor = ll; G_.base = G_.highBid < 1 ? 1 : G_.highBid; G_.multiplier = 1; G_.plays0 = 0; G_.plays1 = 0; G_.plays2 = 0;
  } else {
    G_.actor = (seat + 1) % 3;
  }
  return 0;
}

export function intent(gid: i32, seat: i32, msgPtr: usize): i32 {
  inBump = 65536; // reset input arena (host writes the next message at 65536)
  if (G_.over != -2) return 9;
  if (G_.actor != seat) return 1;
  const raw = readStr(msgPtr);
  const type = getStr(raw, 'type');
  if (G_.phase == 0) {
    let bid = 0;
    if (type == 'bid') bid = getInt(raw, 'value', 0);
    else if (type == 'bid1') bid = 1;
    else if (type == 'bid2') bid = 2;
    else if (type == 'bid3') bid = 3;
    else return 5;
    return doBid(seat, bid);
  }
  if (type == 'pass') {
    if (G_.hasLast == 0) return 6;
    const pc = G_.passCount + 1;
    if (pc >= 2) { G_.hasLast = 0; G_.lastRank = 0; G_.lastLen = 0; G_.lastPlayType = ''; G_.passCount = 0; } else G_.passCount = pc;
    G_.actor = (seat + 1) % 3;
    return 0;
  }
  if (type == 'play') {
    const uids = getIntArray(raw, 'uids');
    if (uids.length == 0) return 7;
    // validate membership
    const hand = G_.hands[seat];
    const vals: i32[] = [];
    for (let i = 0; i < uids.length; i++) {
      let found = false; for (let j = 0; j < hand.length; j++) if (hand[j] == uids[i]) { found = true; break; }
      if (!found) return 8;
      vals.push(G_.cardV[uids[i]]);
    }
    const play = classify(vals);
    if (!play.ok) return 10;
    if (G_.hasLast == 1) {
      const last = new Play(); last.ok = true; last.type = G_.lastPlayType; last.rank = G_.lastRank; last.len = G_.lastLen; last.size = 0;
      if (!beatsPl(play, last)) return 11;
    }
    for (let i = 0; i < uids.length; i++) { removeUid(seat, uids[i]); G_.discard.push(uids[i]); }
    G_.hasLast = 1; G_.lastPlayType = play.type; G_.lastRank = play.rank; G_.lastLen = play.len; G_.passCount = 0;
    if (seat == 0) G_.plays0++; else if (seat == 1) G_.plays1++; else G_.plays2++;
    if (play.type == 'bomb' || play.type == 'rocket') G_.multiplier *= 2;
    if (G_.hands[seat].length == 0) {
      const ll = G_.landlord;
      let spring = false;
      if (seat == ll) {
        let farmersPlayed = 0;
        if (ll != 0) farmersPlayed += G_.plays0; if (ll != 1) farmersPlayed += G_.plays1; if (ll != 2) farmersPlayed += G_.plays2;
        if (farmersPlayed == 0) spring = true;
      } else {
        if (G_.plays0 + G_.plays1 + G_.plays2 <= 0) spring = false;
        let landlordPlays = 0;
        if (ll == 0) landlordPlays = G_.plays0; else if (ll == 1) landlordPlays = G_.plays1; else landlordPlays = G_.plays2;
        if (landlordPlays <= 1) spring = true;
      }
      if (spring) G_.multiplier *= 2;
      G_.score = G_.base * G_.multiplier;
      G_.over = seat;
      return 0;
    }
    G_.actor = (seat + 1) % 3;
    return 0;
  }
  return 12;
}

function rankName(uid: i32): string { return RANKS[G_.cardR[uid]]; }
// hand display order: highest card value first (大王 > 小王 > 2 > A > K ... > 3), same value by uid
function sortedHand(h: i32[]): i32[] {
  const a: i32[] = [];
  for (let i = 0; i < h.length; i++) a.push(h[i]);
  for (let i = 1; i < a.length; i++) { const x = a[i]; const xv = valOf(x); let j = i - 1; while (j >= 0 && (valOf(a[j]) < xv || (valOf(a[j]) == xv && a[j] > x))) { a[j + 1] = a[j]; j--; } a[j + 1] = x; }
  return a;
}
function valOf(uid: i32): i32 { return G_.cardV[uid]; }

export function gview(gid: i32, seat: i32): usize {
  const bidding = G_.phase == 0;
  const ll = G_.landlord;
  let out = '{"game":"doudizhu","title":"斗地主","you":' + seat.toString() + ',"seats":[';
  for (let s = 0; s < 3; s++) {
    if (s) out += ',';
    const st = s == ll ? '地主' : (ll >= 0 ? '农民' : '叫分 -');
    out += '{"seat":' + s.toString() + ',"name":"P' + (s + 1).toString() + '","alive":true,"status":["' + st + '","剩 ' + handLen(s).toString() + '"],"handCount":' + handLen(s).toString() + ',"hand":[';
    if (s == seat) { const ord = sortedHand(G_.hands[s]); for (let i = 0; i < ord.length; i++) { if (i) out += ','; const u = ord[i]; out += '{"uid":' + u.toString() + ',"name":"' + rankName(u) + '","rank":"' + rankName(u) + '","suit":"' + DDZ_SUITS[u % 4] + '","v":' + valOf(u).toString() + '}'; } }
    out += ']}';
  }
  out += '],"table":[';
  for (let i = 0; i < G_.bottom.length; i++) { if (i) out += ','; out += '{"uid":' + G_.bottom[i].toString() + ',"name":"' + rankName(G_.bottom[i]) + '","suit":"' + DDZ_SUITS[G_.bottom[i] % 4] + '"}'; }
  out += '],"chips":["' + (bidding ? '叫地主' : '出牌') + '"],"turn":{"actor":' + (G_.over == -2 ? G_.actor.toString() : 'null') + ',"step":"' + (bidding ? '叫地主' : '出牌') + '","round":1},"prompt":';
  if (G_.over == -2 && seat >= 0 && G_.actor == seat) {
    if (bidding) out += '{"yours":true,"text":"叫地主（0=不叫，1-3 分）","actions":[{"type":"bid","label":"不叫","payload":{"value":0}},{"type":"bid","label":"1 分","payload":{"value":1}},{"type":"bid","label":"2 分","payload":{"value":2}},{"type":"bid","label":"3 分","payload":{"value":3}}]}';
    else out += '{"yours":true,"text":"出牌或过","actions":[{"type":"play","label":"出牌","select":{"from":"hand","min":1,"max":20}},{"type":"pass","label":"过"}]}';
  } else out += 'null';
  out += ',"over":';
  out += G_.over == -2 ? 'null' : '{"winner":' + G_.over.toString() + ',"text":"score ' + G_.score.toString() + '"}';
  // internal state for parity (compare against TS g.vars)
  out += ',"x":{"phase":' + G_.phase.toString() + ',"landlord":' + G_.landlord.toString() + ',"highBid":' + G_.highBid.toString() + ',"passCount":' + G_.passCount.toString() + ',"lastRank":' + G_.lastRank.toString() + ',"hasLast":' + G_.hasLast.toString() + ',"multiplier":' + G_.multiplier.toString() + ',"base":' + G_.base.toString() + ',"score":' + G_.score.toString() + ',"plays0":' + G_.plays0.toString() + ',"plays1":' + G_.plays1.toString() + ',"plays2":' + G_.plays2.toString() + '}';
  out += '}';
  return putStr(out);
}
