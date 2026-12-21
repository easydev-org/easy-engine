// P1 — Chess (国际象棋) as one .wasm (AssemblyScript). 8×8; White (0) first; full legal move generation:
// castling, en passant, promotion (auto-queen), check/checkmate/stalemate, insufficient-material draw.
// ABI: create / intent({"type":"select","target":<pieceUid>}|{"type":"cancel"}|{"type":"move","target":<cellUid>}) / gview.
// piece codes: +white (0) / -black (1); |code| 1 P, 2 N, 3 B, 4 R, 5 Q, 6 K. pieceUid = 10000+slot; cellUid = slot+1.
let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump += len; return p; }
class Ret { data: StaticArray<u8> = new StaticArray<u8>(262144); }
const RET = new Ret();
function putStr(s: string): usize { const b = String.UTF8.encode(s, false); const len = b.byteLength; const p = changetype<usize>(RET.data); store<u32>(p, len); memory.copy(p + 4, changetype<usize>(b), len); return p; }
function readStr(ptr: usize): string { const len = load<u32>(ptr); const b = new Uint8Array(len); memory.copy(changetype<usize>(b.buffer), ptr + 4, len); return String.UTF8.decode(b.buffer); }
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
const ROWS: i32 = 8; const COLS: i32 = 8; const NN: i32 = 64;
const P: i32 = 1; const N: i32 = 2; const B: i32 = 3; const R: i32 = 4; const Q: i32 = 5; const K: i32 = 6;
const KN: StaticArray<i32> = [ -2, -1, -2, 1, 2, -1, 2, 1, -1, -2, -1, 2, 1, -2, 1, 2 ];
const KD: StaticArray<i32> = [ -1, -1, -1, 0, -1, 1, 0, -1, 0, 1, 1, -1, 1, 0, 1, 1 ];
const BDIAG: StaticArray<i32> = [ -1, -1, -1, 1, 1, -1, 1, 1 ];
const RDIR: StaticArray<i32> = [ -1, 0, 1, 0, 0, -1, 0, 1 ];
const QDIR: StaticArray<i32> = [ -1, -1, -1, 1, 1, -1, 1, 1, -1, 0, 1, 0, 0, -1, 0, 1 ];
class G { p: Int32Array = new Int32Array(64); actor: i32 = 0; over: i32 = -2; sel: i32 = -1; ep: i32 = -1; rights: i32 = 15; half: i32 = 0; }
let G_ = new G();
function inb(r: i32, c: i32): bool { return r >= 0 && r < ROWS && c >= 0 && c < COLS; }
function sideOf(pc: i32): i32 { return pc > 0 ? 0 : 1; }
function attacked(p: Int32Array, tr: i32, tc: i32, by: i32): bool {
  const s = by == 0 ? 1 : -1;
  // pawns
  const pr = by == 0 ? tr + 1 : tr - 1;
  if (inb(pr, tc - 1) && p[pr * COLS + tc - 1] == s * P) return true;
  if (inb(pr, tc + 1) && p[pr * COLS + tc + 1] == s * P) return true;
  // knight
  const kn = KN;
  for (let i = 0; i < 16; i += 2) { const rr = tr + kn[i]!; const cc = tc + kn[i + 1]!; if (inb(rr, cc) && p[rr * COLS + cc] == s * N) return true; }
  // king
  const kd = KD;
  for (let i = 0; i < 16; i += 2) { const rr = tr + kd[i]!; const cc = tc + kd[i + 1]!; if (inb(rr, cc) && p[rr * COLS + cc] == s * K) return true; }
  // diagonals (bishop/queen)
  const dg = BDIAG;
  for (let i = 0; i < 8; i += 2) {
    let rr = tr + dg[i]!; let cc = tc + dg[i + 1]!;
    while (inb(rr, cc)) { const pc = p[rr * COLS + cc]; if (pc != 0) { if (pc == s * B || pc == s * Q) return true; break; } rr += dg[i]!; cc += dg[i + 1]!; }
  }
  // orthogonals (rook/queen)
  const rd = RDIR;
  for (let i = 0; i < 8; i += 2) {
    let rr = tr + rd[i]!; let cc = tc + rd[i + 1]!;
    while (inb(rr, cc)) { const pc = p[rr * COLS + cc]; if (pc != 0) { if (pc == s * R || pc == s * Q) return true; break; } rr += rd[i]!; cc += rd[i + 1]!; }
  }
  return false;
}
function inCheck(p: Int32Array, side: i32): bool {
  const k = side == 0 ? K : -K; let ks = -1;
  for (let i = 0; i < NN; i++) if (p[i] == k) { ks = i; break; }
  if (ks < 0) return true;
  return attacked(p, ks / COLS, ks % COLS, 1 - side);
}
// pseudo moves from slot into `out`; returns count. castle flag stored: 0 none, 1 O-O, 2 O-O-O
function pseudo(p: Int32Array, slot: i32, ep: i32, rights: i32, outTo: Int32Array, outCastle: Int32Array): i32 {
  const pc = p[slot]!; if (pc == 0) return 0;
  const side = sideOf(pc); const kind = pc > 0 ? pc : -pc;
  const r = slot / COLS; const c = slot % COLS;
  let n = 0;
  if (kind == P) {
    const dir = side == 0 ? -1 : 1; const startRow = side == 0 ? 6 : 1;
    if (inb(r + dir, c) && p[(r + dir) * COLS + c] == 0) {
      outTo[n] = (r + dir) * COLS + c; outCastle[n] = 0; n++;
      if (r == startRow && p[(r + 2 * dir) * COLS + c] == 0) { outTo[n] = (r + 2 * dir) * COLS + c; outCastle[n] = 0; n++; }
    }
    for (let d = -1; d <= 1; d += 2) {
      const rr = r + dir; const cc = c + d; if (!inb(rr, cc)) continue;
      const t = p[rr * COLS + cc]!;
      if (t != 0 && sideOf(t) != side) { outTo[n] = rr * COLS + cc; outCastle[n] = 0; n++; }
      if (t == 0 && ep == rr * COLS + cc) { const adj = p[r * COLS + cc]!; if (adj == (side == 0 ? -P : P)) { outTo[n] = rr * COLS + cc; outCastle[n] = 0; n++; } }
    }
  } else if (kind == N) {
    const kn = KN;
    for (let i = 0; i < 16; i += 2) { const rr = r + kn[i]!; const cc = c + kn[i + 1]!; if (inb(rr, cc)) { const t = p[rr * COLS + cc]!; if (t == 0 || sideOf(t) != side) { outTo[n] = rr * COLS + cc; outCastle[n] = 0; n++; } } }
  } else if (kind == K) {
    const kd = KD;
    for (let i = 0; i < 16; i += 2) { const rr = r + kd[i]!; const cc = c + kd[i + 1]!; if (inb(rr, cc)) { const t = p[rr * COLS + cc]!; if (t == 0 || sideOf(t) != side) { outTo[n] = rr * COLS + cc; outCastle[n] = 0; n++; } } }
    const home = side == 0 ? 7 : 0;
    if (r == home && c == 4 && !attacked(p, r, 4, 1 - side)) {
      const kBit = side == 0 ? 1 : 4; const qBit = side == 0 ? 2 : 8; const rook = side == 0 ? R : -R;
      if ((rights & kBit) != 0 && p[home * COLS + 5] == 0 && p[home * COLS + 6] == 0 && p[home * COLS + 7] == rook && !attacked(p, home, 5, 1 - side) && !attacked(p, home, 6, 1 - side)) { outTo[n] = home * COLS + 6; outCastle[n] = 1; n++; }
      if ((rights & qBit) != 0 && p[home * COLS + 3] == 0 && p[home * COLS + 2] == 0 && p[home * COLS + 1] == 0 && p[home * COLS + 0] == rook && !attacked(p, home, 3, 1 - side) && !attacked(p, home, 2, 1 - side)) { outTo[n] = home * COLS + 2; outCastle[n] = 2; n++; }
    }
  } else {
    // bishop / rook / queen
    const dirs = kind == B ? BDIAG : (kind == R ? RDIR : QDIR);
    for (let i = 0; i < dirs.length; i += 2) {
      let rr = r + dirs[i]!; let cc = c + dirs[i + 1]!;
      while (inb(rr, cc)) {
        const t = p[rr * COLS + cc]!;
        if (t == 0) { outTo[n] = rr * COLS + cc; outCastle[n] = 0; n++; }
        else { if (sideOf(t) != side) { outTo[n] = rr * COLS + cc; outCastle[n] = 0; n++; } break; }
        rr += dirs[i]!; cc += dirs[i + 1]!;
      }
    }
  }
  return n;
}
// apply a move to a copy q; returns nothing (q modified)
function applyMove(p: Int32Array, from: i32, to: i32, castle: i32, q: Int32Array): void {
  for (let i = 0; i < NN; i++) q[i] = p[i]!;
  const pc = q[from]!; const side = sideOf(pc); const kind = pc > 0 ? pc : -pc;
  const r = from / COLS; const c = from % COLS; const tr = to / COLS; const tc = to % COLS;
  q[from] = 0;
  if (kind == P && c != tc && q[to] == 0) q[r * COLS + tc] = 0; // en passant
  if (kind == K && castle != 0) {
    const home = side == 0 ? 7 : 0;
    if (castle == 1) { q[home * COLS + 5] = q[home * COLS + 7]!; q[home * COLS + 7] = 0; }
    else { q[home * COLS + 3] = q[home * COLS + 0]!; q[home * COLS + 0] = 0; }
  }
  let placed = pc;
  if (kind == P && (tr == 0 || tr == 7)) placed = side == 0 ? Q : -Q;
  q[to] = placed;
}
const tmpTo: Int32Array = new Int32Array(64);
const tmpCastle: Int32Array = new Int32Array(64);
const tmpQ: Int32Array = new Int32Array(64);
function hasLegal(B: G, slot: i32): bool {
  const pc = B.p[slot]!; if (pc == 0) return false;
  const side = sideOf(pc);
  const n = pseudo(B.p, slot, B.ep, B.rights, tmpTo, tmpCastle);
  for (let i = 0; i < n; i++) {
    applyMove(B.p, slot, tmpTo[i]!, tmpCastle[i]!, tmpQ);
    if (!inCheck(tmpQ, side)) return true;
  }
  return false;
}
function anyLegal(B: G, side: i32): bool {
  for (let s = 0; s < NN; s++) { const pc = B.p[s]!; if (pc != 0 && sideOf(pc) == side) if (hasLegal(B, s)) return true; }
  return false;
}
function insufficient(p: Int32Array): bool {
  let minor = 0;
  for (let i = 0; i < NN; i++) { const pc = p[i]!; if (pc == 0) continue; const k = pc > 0 ? pc : -pc; if (k == K) continue; if (k == N || k == B) minor++; else return false; }
  return minor <= 1;
}
export function create(seed: i32, seats: i32): i32 {
  inBump = 65536; G_ = new G();
  for (let i = 0; i < NN; i++) G_.p[i] = 0;
  const back = [ R, N, B, Q, K, B, N, R ];
  for (let c = 0; c < COLS; c++) {
    G_.p[0 * COLS + c] = -back[c]!; G_.p[7 * COLS + c] = back[c]!;
    G_.p[1 * COLS + c] = -P; G_.p[6 * COLS + c] = P;
  }
  G_.actor = 0; G_.over = -2; G_.sel = -1; G_.ep = -1; G_.rights = 15; G_.half = 0;
  return 1;
}
export function intent(gid: i32, seat: i32, msgPtr: usize): i32 {
  inBump = 65536; // reset input arena (host writes the next message at 65536)
  if (G_.over != -2) return 9;
  if (G_.actor != seat) return 1;
  const raw = readStr(msgPtr);
  const type = getStr(raw, 'type');
  if (type == 'select') {
    let slot = -1;
    if (raw.indexOf('"target"') >= 0) { const t = getInt(raw, 'target', -1); slot = t >= 10000 ? t - 10000 : t - 1; }
    else if (raw.indexOf('"uid"') >= 0) { const t = getInt(raw, 'uid', -1); slot = t >= 10000 ? t - 10000 : t - 1; }
    else if (raw.indexOf('"uids"') >= 0) { const b = raw.indexOf('[', raw.indexOf('"uids"')); const e = raw.indexOf(']', b); if (b >= 0 && e > b) { const inner = raw.substring(b + 1, e).trim(); if (inner.length) { const t = I32.parseInt(inner); slot = t >= 10000 ? t - 10000 : t - 1; } } }
    else if (raw.indexOf('"slot"') >= 0) slot = getInt(raw, 'slot', -1);
    if (slot < 0 || slot >= NN) return 2;
    const pc = G_.p[slot]!; if (pc == 0 || sideOf(pc) != seat) return 3;
    if (!hasLegal(G_, slot)) return 4;
    G_.sel = slot; return 0;
  }
  if (type == 'cancel') { G_.sel = -1; return 0; }
  if (type == 'move') {
    let from = G_.sel;
    if (raw.indexOf('"from"') >= 0) { const t = getInt(raw, 'from', -1); from = t >= 10000 ? t - 10000 : t - 1; }
    else if (raw.indexOf('"uid"') >= 0) { const t = getInt(raw, 'uid', -1); from = t >= 10000 ? t - 10000 : t - 1; }
    let to = -1;
    if (raw.indexOf('"target"') >= 0) { const t = getInt(raw, 'target', -1); to = t >= 10000 ? t - 10000 : t - 1; }
    else if (raw.indexOf('"slot"') >= 0) to = getInt(raw, 'slot', -1);
    else if (raw.indexOf('"row"') >= 0 && raw.indexOf('"col"') >= 0) to = getInt(raw, 'row', -1) * COLS + getInt(raw, 'col', -1);
    if (from < 0 || from >= NN) return 5;
    if (to < 0 || to >= NN) return 6;
    const pc = G_.p[from]!; if (pc == 0 || sideOf(pc) != seat) return 3;
    const n = pseudo(G_.p, from, G_.ep, G_.rights, tmpTo, tmpCastle);
    let mKind = -1; let castle = 0;
    for (let i = 0; i < n; i++) if (tmpTo[i] == to) { mKind = tmpTo[i]!; castle = tmpCastle[i]!; break; }
    if (mKind < 0) return 7;
    applyMove(G_.p, from, to, castle, tmpQ);
    if (inCheck(tmpQ, seat)) return 8;
    const kind = pc > 0 ? pc : -pc;
    if (kind == K) { if (seat == 0) G_.rights &= ~3; else G_.rights &= ~12; }
    if (from == (seat == 0 ? 63 : 7) || to == (seat == 0 ? 63 : 7)) { if (seat == 0) G_.rights &= ~1; else G_.rights &= ~4; }
    if (from == (seat == 0 ? 56 : 0) || to == (seat == 0 ? 56 : 0)) { if (seat == 0) G_.rights &= ~2; else G_.rights &= ~8; }
    const fr = from / COLS; const fc = from % COLS; const tr = to / COLS;
    if (kind == P && (tr - fr == 2 || fr - tr == 2)) G_.ep = (fr + tr) / 2 * COLS + fc; else G_.ep = -1;
    const captured = G_.p[to] != 0 || (kind == P && fc != to % COLS);
    if (kind == P || captured) G_.half = 0; else G_.half += 1;
    for (let i = 0; i < NN; i++) G_.p[i] = tmpQ[i]!;
    G_.sel = -1;
    const opp = 1 - seat;
    if (!anyLegal(G_, opp)) {
      if (inCheck(G_.p, opp)) G_.over = seat; else G_.over = -1;
      return 0;
    }
    if (G_.half >= 100 || insufficient(G_.p)) { G_.over = -1; return 0; }
    G_.actor = opp;
    return 0;
  }
  return 10;
}
function glyphCode(pc: i32): string {
  const k = pc > 0 ? pc : -pc; const white = pc > 0;
  if (k == P) return white ? '♙' : '♟';
  if (k == N) return white ? '♘' : '♞';
  if (k == B) return white ? '♗' : '♝';
  if (k == R) return white ? '♖' : '♜';
  if (k == Q) return white ? '♕' : '♛';
  return white ? '♔' : '♚';
}
function fx(v: i32): string { const ip = v / 100000; let fp = v % 100000; let s = fp.toString(); while (s.length < 5) s = '0' + s; return ip.toString() + '.' + s; }
export function gview(gid: i32, seat: i32): usize {
  let out = '{"game":"chess","title":"国际象棋","you":' + seat.toString() + ',"seats":[';
  const chk = G_.over == -2 ? inCheck(G_.p, G_.actor) : false;
  for (let s = 0; s < 2; s++) {
    if (s) out += ',';
    out += '{"seat":' + s.toString() + ',"name":"P' + (s + 1).toString() + '","alive":true,"status":["' + (s == 0 ? '白 ♔' : '黑 ♚') + '"' + (chk && G_.actor == s ? ',"将军!"' : '') + '],"handCount":0,"hand":[]}';
  }
  out += '],"table":[';
  let f = true;
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const sl = r * COLS + c; const pc = G_.p[sl]!; if (pc == 0) continue;
    if (!f) out += ','; f = false;
    const gph = glyphCode(pc);
    out += '{"uid":' + (10000 + sl).toString() + ',"name":"' + gph + '","kind":"piece","color":"' + (pc > 0 ? 'white' : 'black') + '","glyph":"' + gph + '","x":' + fx(((c * 2 + 1) * 100000) / 16) + ',"y":' + fx(((r * 2 + 1) * 100000) / 16) + ',"slot":' + sl.toString() + '}';
  }
  out += '],"cells":[';
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const sl = r * COLS + c; if (sl) out += ',';
    const dark = (r + c) % 2 == 1;
    out += '{"uid":' + (sl + 1).toString() + ',"slot":' + sl.toString() + ',"row":' + r.toString() + ',"col":' + c.toString() + (G_.p[sl] != 0 ? ',"occupied":' + (10000 + sl).toString() : '') + ',"hint":"' + (dark ? 'dark' : 'light') + '"}';
  }
  out += '],"chips":["' + (G_.over != -2 ? '结束' : (G_.actor == 0 ? '轮到 白方' : '轮到 黑方')) + '"' + (chk ? ',"将军"' : '') + '],"turn":{"actor":' + (G_.over == -2 ? G_.actor.toString() : 'null') + ',"step":"' + (G_.sel < 0 ? 'select' : 'move') + '","round":1},"prompt":';
  if (G_.over == -2 && seat >= 0 && G_.actor == seat) {
    if (G_.sel < 0) {
      out += '{"yours":true,"text":"选择要走的棋子","actions":[{"type":"select","label":"选择棋子","select":{"from":"table","min":1,"max":1},"choices":[';
      let fc = true;
      for (let s = 0; s < NN; s++) { const pc = G_.p[s]!; if (pc == 0 || sideOf(pc) != G_.actor) continue; if (!hasLegal(G_, s)) continue; if (!fc) out += ','; fc = false; out += (10000 + s).toString(); }
      out += '],"immediate":true}]}';
    } else {
      out += '{"yours":true,"text":"点击目标格","actions":[{"type":"move","label":"走子","target":{"kind":"slot","targets":[';
      let ft = true;
      const pc = G_.p[G_.sel]!;
      const n = pseudo(G_.p, G_.sel, G_.ep, G_.rights, tmpTo, tmpCastle);
      const side = sideOf(pc);
      for (let i = 0; i < n; i++) { applyMove(G_.p, G_.sel, tmpTo[i]!, tmpCastle[i]!, tmpQ); if (!inCheck(tmpQ, side)) { if (!ft) out += ','; ft = false; out += (tmpTo[i]! + 1).toString(); } }
      out += ']}},{"type":"cancel","label":"取消"}]}';
    }
  } else out += 'null';
  out += ',"over":';
  out += G_.over == -2 ? 'null' : ('{"winner":' + (G_.over == -1 ? '-1' : G_.over.toString()) + ',"text":"done"}');
  out += '}';
  return putStr(out);
}
