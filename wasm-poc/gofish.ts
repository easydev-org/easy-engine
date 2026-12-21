// P1 — 钓鱼 Go Fish as one .wasm. Ranks 0..12 (A..K). Deal 5 each, ask a seat for a rank: transfer all
// matches (keep turn) or go fish (draw, pass). Books (4 of a rank) scored; deck-out -> most books wins.
// ABI: create(seed,seats) / intent(gid,seat,{"type":"ask","rank":R,"target":T}) / gview.
let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump += len; return p; }
class Ret { data: StaticArray<u8> = new StaticArray<u8>(131072); }
const RET = new Ret();
function putStr(s: string): usize { const b = String.UTF8.encode(s, false); const len = b.byteLength; const p = changetype<usize>(RET.data); store<u32>(p, len); memory.copy(p + 4, changetype<usize>(b), len); return p; }
function readStr(ptr: usize): string { const len = load<u32>(ptr); const b = new Uint8Array(len); memory.copy(changetype<usize>(b.buffer), ptr + 4, len); return String.UTF8.decode(b.buffer); }

let rngState: u32 = 0;
function nextRng(): f64 { rngState = rngState + 0x6d2b79f5; let t = rngState; t = (t ^ (t >>> 15)) * (t | 1); t = t ^ (t + ((t ^ (t >>> 7)) * (t | 61))); return <f64>((t ^ (t >>> 14)) >>> 0) / 4294967296.0; }
function randInt(n: i32): i32 { return <i32>Math.floor(nextRng() * <f64>n); }

const GF_SUITS: string[] = ['♠','♥','♣','♦'];
const NAMES = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
class G { deck: i32[] = []; hands: i32[][] = []; actor: i32 = 0; over: i32 = -2; n: i32 = 0; }
let G_ = new G();

function draw(p: i32): bool { if (G_.deck.length == 0) return false; G_.hands[p].push(G_.deck.pop()); return true; }
function countRank(h: i32[], r: i32): i32 { let c = 0; for (let i = 0; i < h.length; i++) if (h[i] == r) c++; return c; }
function books(p: i32): i32 { let b = 0; for (let r = 0; r < 13; r++) if (countRank(G_.hands[p], r) >= 4) b++; return b; }

export function create(seed: i32, seats: i32): i32 {
  inBump = 65536; rngState = seed >>> 0; G_ = new G(); G_.n = seats;
  const deck: i32[] = [];
  for (let r = 0; r < 13; r++) for (let c = 0; c < 4; c++) deck.push(r);
  for (let i = deck.length - 1; i > 0; i--) { const j = randInt(i + 1); const t = deck[i]; deck[i] = deck[j]; deck[j] = t; }
  G_.deck = deck;
  for (let s = 0; s < seats; s++) G_.hands.push([]);
  for (let s = 0; s < seats; s++) for (let k = 0; k < 5; k++) draw(s);
  G_.actor = 0; G_.over = -2;
  return 1;
}

function check(): void {
  if (G_.deck.length > 0) return;
  let best = -1, win = -1, tie = false;
  for (let s = 0; s < G_.n; s++) { const b = books(s); if (b > best) { best = b; win = s; tie = false; } else if (b == best) tie = true; }
  G_.over = tie ? -1 : win;
}

export function intent(gid: i32, seat: i32, msgPtr: usize): i32 {
  inBump = 65536; // reset input arena (host writes the next message at 65536)
  if (G_.over != -2) return 9;
  if (G_.actor != seat) return 1;
  const raw = readStr(msgPtr);
  let rank = -1; let target = -1;
  { const r = raw.indexOf('"rank"'); if (r >= 0) { const c = raw.indexOf(':', r); let e = c + 1; while (e < raw.length && raw.charCodeAt(e) == 32) e++; let n = ''; while (e < raw.length) { const ch = raw.charCodeAt(e); if (ch >= 48 && ch <= 57) { n += raw.charAt(e); e++; } else break; } if (n.length) rank = I32.parseInt(n); else { const q1 = raw.indexOf('"', c); const q2 = raw.indexOf('"', q1 + 1); const nm = raw.substring(q1 + 1, q2); for (let i = 0; i < 13; i++) if (NAMES[i] == nm) rank = i; } } }
  { const t = raw.indexOf('"target"'); if (t >= 0) { const c = raw.indexOf(':', t); let e = c + 1; while (e < raw.length && raw.charCodeAt(e) == 32) e++; let n = ''; while (e < raw.length) { const ch = raw.charCodeAt(e); if (ch >= 48 && ch <= 57) { n += raw.charAt(e); e++; } else break; } if (n.length) target = I32.parseInt(n); } }
  if (target < 0 || target >= G_.n || target == seat) return 2;
  // transfer any matching cards from target to seat
  let gave = 0;
  const kept: i32[] = [];
  const th = G_.hands[target];
  for (let i = 0; i < th.length; i++) { if (th[i] == rank) { G_.hands[seat].push(th[i]); gave++; } else kept.push(th[i]); }
  G_.hands[target] = kept;
  if (gave == 0) { draw(seat); G_.actor = (seat + 1) % G_.n; }
  check();
  return 0;
}

export function gview(gid: i32, seat: i32): usize {
  let out = '{"game":"gofish","title":"钓鱼","you":' + seat.toString() + ',"seats":[';
  for (let s = 0; s < G_.n; s++) {
    if (s) out += ',';
    out += '{"seat":' + s.toString() + ',"name":"P' + (s + 1).toString() + '","alive":true,"status":["书 ' + books(s).toString() + '"],"handCount":' + G_.hands[s].length.toString() + ',"hand":[';
    if (s == seat) { for (let i = 0; i < G_.hands[s].length; i++) { const r = G_.hands[s][i]; if (i) out += ','; out += '{"uid":' + i.toString() + ',"name":"' + NAMES[r] + '","kind":"card","rank":"' + NAMES[r] + '","suit":"' + GF_SUITS[(i * 3 + r) % 4] + '"}'; } }
    out += ']}';
  }
  out += '],"table":[],"chips":["牌堆 ' + G_.deck.length.toString() + '"],"turn":{"actor":' + (G_.over == -2 ? G_.actor.toString() : 'null') + ',"step":"ask","round":1},"prompt":';
  if (G_.over == -2 && G_.actor == seat) {
    out += '{"yours":true,"text":"选择要问的牌与对象","actions":[{"type":"ask","label":"问牌","select":{"from":"hand","min":1,"max":1},"target":{"kind":"player","targets":[';
    for (let s2 = 0; s2 < G_.n; s2++) { if (s2 == seat) continue; if (out.charAt(out.length - 1) != '[') out += ','; out += s2.toString(); }
    out += ']}}]}';
  }
  else out += 'null';
  out += ',"over":';
  out += G_.over == -2 ? 'null' : '{"winner":' + (G_.over == -1 ? '-1' : G_.over.toString()) + ',"text":"done"}';
  out += '}';
  return putStr(out);
}
