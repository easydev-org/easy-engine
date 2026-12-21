// P1 — Gomoku (五子棋) as one .wasm (AssemblyScript). 15×15 grid; alternate placing stones on EMPTY
// intersections; 5 in a row wins; full board draws.
// ABI: create(seed,seats) / intent(gid,seat,msgPtr) where msg = {"type":"place","target":cellUid} or
// {"type":"place","slot":slot}. cellUid = slot+1, slot = row*15+col.
// gview emits: seats, table (stones with x/y as fixed-point CX/CY fields? -> we emit numbers as decimal
// strings via a tiny fixed-point formatter), cells (all 225 intersections with row/col), chips, turn, prompt.
let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump += len; return p; }
class Ret { data: StaticArray<u8> = new StaticArray<u8>(262144); }
const RET = new Ret();
function putStr(s: string): usize { const b = String.UTF8.encode(s, false); const len = b.byteLength; const p = changetype<usize>(RET.data); store<u32>(p, len); memory.copy(p + 4, changetype<usize>(b), len); return p; }
function readStr(ptr: usize): string { const len = load<u32>(ptr); const b = new Uint8Array(len); memory.copy(changetype<usize>(b.buffer), ptr + 4, len); return String.UTF8.decode(b.buffer); }

const SIZE: i32 = 15;
const NN: i32 = SIZE * SIZE;
const BLACK: i32 = 0;

class G { board: i32[] = []; actor: i32 = 0; over: i32 = -2; moves: i32 = 0; }
let G_ = new G();

function getInt(raw: string, key: string, def: i32): i32 {
  const k = raw.indexOf('"' + key + '"'); if (k < 0) return def;
  const c = raw.indexOf(':', k); if (c < 0) return def;
  let e = c + 1; const n = raw.length;
  while (e < n && raw.charCodeAt(e) == 32) e++;
  let neg = false; if (e < n && raw.charCodeAt(e) == 45) { neg = true; e++; }
  let s = ''; while (e < n) { const ch = raw.charCodeAt(e); if (ch >= 48 && ch <= 57) { s += raw.charAt(e); e++; } else break; }
  if (!s.length) return def;
  const v = I32.parseInt(s); return neg ? -v : v;
}
function getStr(raw: string, key: string): string {
  const k = raw.indexOf('"' + key + '"'); if (k < 0) return '';
  const c = raw.indexOf(':', k); if (c < 0) return '';
  const q1 = raw.indexOf('"', c); if (q1 < 0) return '';
  const q2 = raw.indexOf('"', q1 + 1); if (q2 < 0) return '';
  return raw.substring(q1 + 1, q2);
}

// fixed-point (5 decimals) decimal string without float formatting (AssemblyScript stub runtime has no ftoa)
function fx100000(v: i32): string {
  // v is a numerator scaled by 100000; print integer.frac
  let ip = v / 100000; let fp = v % 100000; if (fp < 0) { fp = -fp; if (ip == 0) return '-' + fracStr(fp); }
  return ip.toString() + '.' + fracStr(fp);
}
function fracStr(fp: i32): string { let s = fp.toString(); while (s.length < 5) s = '0' + s; return s; }
// cell centre coordinate as fraction of board: (r+0.5)/15 in 5-decimal fixed point
function centre(r: i32): i32 { return ((r * 2 + 1) * 100000) / (SIZE * 2); }

function stone(r: i32, c: i32): i32 {
  if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) return -1;
  return G_.board[r * SIZE + c];
}
function fiveInRow(r: i32, c: i32, owner: i32): bool {
  for (let d = 0; d < 4; d++) {
    let dr = 0; let dc = 0;
    if (d == 0) { dr = 0; dc = 1; } else if (d == 1) { dr = 1; dc = 0; } else if (d == 2) { dr = 1; dc = 1; } else { dr = 1; dc = -1; }
    let n = 1;
    for (let s = 1; s >= -1; s -= 2) {
      let rr = r + dr * s; let cc = c + dc * s;
      while (stone(rr, cc) == owner) { n++; rr += dr * s; cc += dc * s; }
    }
    if (n >= 5) return true;
  }
  return false;
}

export function create(seed: i32, seats: i32): i32 {
  inBump = 65536; G_ = new G();
  for (let i = 0; i < NN; i++) G_.board.push(-1);
  G_.actor = 0; G_.over = -2; G_.moves = 0;
  return 1;
}

export function intent(gid: i32, seat: i32, msgPtr: usize): i32 {
  inBump = 65536; // reset input arena (host writes the next message at 65536)
  if (G_.over != -2) return 9;
  if (G_.actor != seat) return 1;
  const raw = readStr(msgPtr);
  const type = getStr(raw, 'type');
  if (type != 'place') return 5;
  let slot = -1;
  if (raw.indexOf('"target"') >= 0) { const t = getInt(raw, 'target', -1); if (t >= 1) slot = t - 1; }
  else if (raw.indexOf('"slot"') >= 0) slot = getInt(raw, 'slot', -1);
  else if (raw.indexOf('"row"') >= 0 && raw.indexOf('"col"') >= 0) slot = getInt(raw, 'row', -1) * SIZE + getInt(raw, 'col', -1);
  if (slot < 0 || slot >= NN) return 2;
  if (G_.board[slot] != -1) return 3; // occupied
  G_.board[slot] = seat;
  G_.moves += 1;
  const r = slot / SIZE; const c = slot % SIZE;
  if (fiveInRow(r, c, seat)) { G_.over = seat; return 0; }
  if (G_.moves >= NN) { G_.over = -1; return 0; }
  G_.actor = seat == 0 ? 1 : 0;
  return 0;
}

export function gview(gid: i32, seat: i32): usize {
  let out = '{"game":"gomoku","title":"五子棋","you":' + seat.toString() + ',"seats":[';
  for (let s = 0; s < 2; s++) {
    if (s) out += ',';
    out += '{"seat":' + s.toString() + ',"name":"P' + (s + 1).toString() + '","alive":true,"status":["' + (s == BLACK ? '黑' : '白') + ' ' + countStones(s).toString() + '"],"handCount":0,"hand":[]}';
  }
  out += '],"table":[';
  let first = true;
  for (let slot = 0; slot < NN; slot++) {
    const o = G_.board[slot]; if (o < 0) continue;
    if (!first) out += ','; first = false;
    const r = slot / SIZE; const c = slot % SIZE;
    const g = o == 0 ? '●' : '○';
    out += '{"uid":' + (10000 + slot).toString() + ',"name":"' + g + '","kind":"piece","color":"' + (o == 0 ? 'black' : 'white') + '","glyph":"' + g + '","x":' + fx100000(centre(c)) + ',"y":' + fx100000(centre(r)) + '}';
  }
  out += '],"cells":[';
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
    const slot = r * SIZE + c; if (slot) out += ',';
    out += '{"uid":' + (slot + 1).toString() + ',"slot":' + slot.toString() + ',"row":' + r.toString() + ',"col":' + c.toString() + (G_.board[slot] >= 0 ? ',"occupied":' + (10000 + slot).toString() : '') + '}';
  }
  out += '],"chips":["黑 ' + countStones(0).toString() + ' 手","白 ' + countStones(1).toString() + ' 手","轮到 ' + (G_.over == -2 ? (G_.actor == 0 ? '黑' : '白') : '-') + '"],"turn":{"actor":' + (G_.over == -2 ? G_.actor.toString() : 'null') + ',"step":"place","round":1},"prompt":';
  if (G_.over == -2 && seat >= 0 && G_.actor == seat) {
    out += '{"yours":true,"text":"点击一个空位落子","actions":[{"type":"place","label":"落子","target":{"kind":"slot","targets":[';
    let f = true;
    for (let slot = 0; slot < NN; slot++) { if (G_.board[slot] >= 0) continue; if (!f) out += ','; f = false; out += (slot + 1).toString(); }
    out += ']}}]}';
  } else out += 'null';
  out += ',"over":';
  out += G_.over == -2 ? 'null' : '{"winner":' + (G_.over == -1 ? '-1' : G_.over.toString()) + ',"text":"done"}';
  out += '}';
  return putStr(out);
}
function countStones(p: i32): i32 { let n = 0; for (let i = 0; i < NN; i++) if (G_.board[i] == p) n++; return n; }
