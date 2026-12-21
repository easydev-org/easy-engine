// P1 — 情书 Love Letter (2-player) as one .wasm. 16-card deck (1-8 with copies), 1 set aside, 1 each,
// draw-to-2 at turn start, play one, card effects (Guard guess/Priest peek/Baron/Handmaid/Prince/King/
// Countess-must/Princess), elimination-to-last or deck-out higher card.
// ABI: create(seed,seats=2) / intent(gid,seat,{"type":"play","uid":N,"guess":G}) / gview.
let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump += len; return p; }
class Ret { data: StaticArray<u8> = new StaticArray<u8>(131072); }
const RET = new Ret();
function putStr(s: string): usize { const b = String.UTF8.encode(s, false); const len = b.byteLength; const p = changetype<usize>(RET.data); store<u32>(p, len); memory.copy(p + 4, changetype<usize>(b), len); return p; }
function readStr(ptr: usize): string { const len = load<u32>(ptr); const b = new Uint8Array(len); memory.copy(changetype<usize>(b.buffer), ptr + 4, len); return String.UTF8.decode(b.buffer); }
let rngState: u32 = 0;
function nextRng(): f64 { rngState = rngState + 0x6d2b79f5; let t = rngState; t = (t ^ (t >>> 15)) * (t | 1); t = t ^ (t + ((t ^ (t >>> 7)) * (t | 61))); return <f64>((t ^ (t >>> 14)) >>> 0) / 4294967296.0; }
function randInt(n: i32): i32 { return <i32>Math.floor(nextRng() * <f64>n); }

// value 1..8 ; copies
const COUNTS: i32[] = [0, 5, 2, 2, 2, 2, 1, 1, 1]; // index by value 1..8
const NAMES: string[] = ['', '守卫', '神父', '男爵', '侍女', '王子', '国王', '女伯爵', '公主'];
class G { deck: i32[] = []; hands: i32[][] = []; actor: i32 = 0; over: i32 = -2; elim: bool[] = []; prot: bool[] = []; peek: i32[] = []; }
let G_ = new G();

function draw(p: i32): bool { if (G_.deck.length == 0) return false; G_.hands[p].push(G_.deck.pop()); return true; }
function alive(p: i32): bool { return !G_.elim[p]; }
function nextAlive(from: i32): i32 { const n = 2; let s = from; for (let i = 0; i < n; i++) { s = (s + 1) % n; if (alive(s)) return s; } return from; }
function eliminate(p: i32): void { G_.elim[p] = true; G_.hands[p] = []; const other = 1 - p; if (alive(other)) G_.over = other; else G_.over = -1; }

export function create(seed: i32, seats: i32): i32 {
  inBump = 65536; rngState = seed >>> 0; G_ = new G();
  const deck: i32[] = [];
  for (let v = 1; v <= 8; v++) for (let c = 0; c < COUNTS[v]; c++) deck.push(v);
  for (let i = deck.length - 1; i > 0; i--) { const j = randInt(i + 1); const t = deck[i]; deck[i] = deck[j]; deck[j] = t; }
  G_.deck = deck;
  G_.deck.pop(); // set aside one
  G_.hands = [[], []]; G_.elim = [false, false]; G_.prot = [false, false]; G_.peek = [0, 0];
  draw(0); draw(1);
  G_.actor = 0; draw(0); // seat 0 draws to 2
  G_.over = -2;
  return 1;
}

export function intent(gid: i32, seat: i32, msgPtr: usize): i32 {
  inBump = 65536; // reset input arena (host writes the next message at 65536)
  if (G_.over != -2) return 9;
  if (G_.actor != seat) return 1;
  const raw = readStr(msgPtr);
  let uid = -1, guess = 0;
  { const u = raw.indexOf('"uid"'); if (u >= 0) { const c = raw.indexOf(':', u); let e = c + 1; while (e < raw.length && raw.charCodeAt(e) == 32) e++; let n = ''; while (e < raw.length) { const ch = raw.charCodeAt(e); if (ch >= 48 && ch <= 57) { n += raw.charAt(e); e++; } else break; } if (n.length) uid = I32.parseInt(n); } }
  { const q = raw.indexOf('"guess"'); if (q >= 0) { const c = raw.indexOf(':', q); let e = c + 1; while (e < raw.length && raw.charCodeAt(e) == 32) e++; let n = ''; while (e < raw.length) { const ch = raw.charCodeAt(e); if (ch >= 48 && ch <= 57) { n += raw.charAt(e); e++; } else break; } if (n.length) guess = I32.parseInt(n); } }
  const hand = G_.hands[seat];
  if (uid < 0 || uid >= hand.length) return 2;
  const v = hand[uid];
  // Countess rule: holding 7 with 6 or 5 -> must play 7
  let hasK = false, hasP = false, hasC = false;
  for (let i = 0; i < hand.length; i++) { if (hand[i] == 6) hasK = true; if (hand[i] == 5) hasP = true; if (hand[i] == 7) hasC = true; }
  if (v != 7 && hasC && (hasK || hasP)) return 3;
  const other = 1 - seat;
  G_.peek[seat] = 0; // clear my previous peek
  // play v
  hand.splice(uid, 1);
  const protectedOther = G_.prot[other];
  if (v == 1) { if (guess >= 2 && guess <= 8 && !protectedOther && G_.hands[other].length && G_.hands[other][0] == guess) eliminate(other); }
  else if (v == 2) { if (G_.hands[other].length) G_.peek[seat] = G_.hands[other][0]; }
  else if (v == 3) { if (!protectedOther && hand.length && G_.hands[other].length) { const mv = hand[0], ov = G_.hands[other][0]; if (mv < ov) eliminate(seat); else if (ov < mv) eliminate(other); } }
  else if (v == 4) { G_.prot[seat] = true; }
  else if (v == 5) { if (!protectedOther && G_.hands[other].length) { const d = G_.hands[other][0]; G_.hands[other].splice(0, 1); if (d == 8) eliminate(other); else draw(other); } }
  else if (v == 6) { if (!protectedOther && hand.length && G_.hands[other].length) { const a = hand[0], b = G_.hands[other][0]; G_.hands[seat] = [b]; G_.hands[other] = [a]; } }
  else if (v == 8) { eliminate(seat); }
  if (G_.over != -2) return 0;
  if (G_.deck.length == 0) { endRound(); return 0; }
  G_.prot[seat] = false;
  const nxt = nextAlive(seat); G_.actor = nxt;
  if (alive(nxt) && G_.hands[nxt].length < 2 && G_.deck.length > 0) draw(nxt);
  return 0;
}

function endRound(): void {
  let best = -1; let win = -1;
  for (let p = 0; p < 2; p++) { if (!alive(p)) continue; const v = G_.hands[p].length ? G_.hands[p][0] : 0; if (v > best) { best = v; win = p; } else if (v == best) win = -1; }
  G_.over = win;
}

export function gview(gid: i32, seat: i32): usize {
  let out = '{"game":"loveletter","title":"情书","you":' + seat.toString() + ',"seats":[';
  for (let p = 0; p < 2; p++) {
    if (p) out += ',';
    out += '{"seat":' + p.toString() + ',"name":"P' + (p + 1).toString() + '","alive":' + (alive(p) ? 'true' : 'false') + ',"status":["剩 ' + G_.hands[p].length.toString() + ' 张"' + (G_.prot[p] ? ',"🛡侍女保护"' : '') + '],"handCount":' + G_.hands[p].length.toString() + ',"hand":[';
    if (p == seat) { for (let i = 0; i < G_.hands[p].length; i++) { const v = G_.hands[p][i]; if (i) out += ','; out += '{"uid":' + i.toString() + ',"name":"' + NAMES[v] + '","kind":"card","rank":"' + v.toString() + '"}'; } }
    out += ']}';
  }
  out += '],"table":[],"chips":["牌堆 ' + G_.deck.length.toString() + '"],"turn":{"actor":' + (G_.over == -2 ? G_.actor.toString() : 'null') + ',"step":"play","round":1},"prompt":';
  if (G_.over == -2 && seat >= 0 && G_.actor == seat) {
    out += '{"yours":true,"text":"打出一张牌","actions":[{"type":"play","label":"出牌","select":{"from":"hand","min":1,"max":1},"target":{"kind":"player","targets":[';
    let fl = true;
    for (let s2 = 0; s2 < 2; s2++) { if (s2 == seat || !alive(s2)) continue; if (!fl) out += ','; fl = false; out += s2.toString(); }
    out += ']}}]}';
  }
  else out += 'null';
  out += ',"over":';
  out += G_.over == -2 ? 'null' : '{"winner":' + (G_.over == -1 ? '-1' : G_.over.toString()) + ',"text":"done"}';
  out += '}';
  return putStr(out);
}
