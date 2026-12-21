// P1 — Xiangqi (中国象棋) as one .wasm (AssemblyScript). 9×10; Red (0) first.
// K general, A advisor, E elephant, H horse, R chariot, C cannon, P soldier; palace, river, eye/leg blocks,
// cannon screens, flying general, self-check filter; no legal moves loses.
// ABI: create / intent({"type":"select","target":<pieceUid>}|{"type":"cancel"}|{"type":"move","target":<cellUid>}) / gview.
// piece code +red / -black; K1 A2 E3 H4 R5 C6 P7; pieceUid = 10000+slot; cellUid = slot+1 (slot = r*9+c).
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
const ROWS: i32 = 10; const COLS: i32 = 9; const NN: i32 = 90;
const K: i32 = 1; const A: i32 = 2; const E: i32 = 3; const H: i32 = 4; const R: i32 = 5; const C: i32 = 6; const P: i32 = 7;
const D4: StaticArray<i32> = [ -1, 0, 1, 0, 0, -1, 0, 1 ];
const DD: StaticArray<i32> = [ -1, -1, -1, 1, 1, -1, 1, 1 ];
const KN: StaticArray<i32> = [ -2, -1, -2, 1, 2, -1, 2, 1, -1, -2, -1, 2, 1, -2, 1, 2 ];
const EL: StaticArray<i32> = [ -2, -2, -2, 2, 2, -2, 2, 2 ];
class G { p: Int32Array = new Int32Array(90); actor: i32 = 0; over: i32 = -2; sel: i32 = -1; half: i32 = 0; }
let G_ = new G();
const tmpTo: Int32Array = new Int32Array(64);
const tmpQ: Int32Array = new Int32Array(90);
function inb(r: i32, c: i32): bool { return r >= 0 && r < ROWS && c >= 0 && c < COLS; }
function on(p: Int32Array, r: i32, c: i32): i32 { if (!inb(r, c)) return 0; return p[r * COLS + c]!; }
function sideOf(pc: i32): i32 { return pc > 0 ? 0 : 1; }
function inPalace(side: i32, r: i32, c: i32): bool { return c >= 3 && c <= 5 && (side == 0 ? (r >= 7 && r <= 9) : (r >= 0 && r <= 2)); }
function attacked(p: Int32Array, tr: i32, tc: i32, by: i32): bool {
  const s = by == 0 ? 1 : -1;
  // rays: rook (first piece), cannon (second piece), flying general on file
  for (let d = 0; d < 4; d++) {
    const dr = D4[d * 2]!; const dc = D4[d * 2 + 1]!;
    let rr = tr + dr; let cc = tc + dc; let blockers = 0;
    while (inb(rr, cc)) {
      const pc = p[rr * COLS + cc]!;
      if (pc != 0) {
        if (blockers == 0) {
          const kind = pc > 0 ? pc : -pc; const owner = sideOf(pc);
          if (owner == by) {
            if (kind == R) return true;
            if (kind == K) {
              if (Math.abs(rr - tr) + Math.abs(cc - tc) == 1 && inPalace(by, tr, tc)) return true;
              if (dc == 0 && sameFileGenerals(p, tr, tc, rr, cc)) return true;
            }
          }
          blockers = 1;
        } else if (blockers == 1) {
          if (sideOf(pc) == by && (pc == s * C || pc == -s * C)) return true;
          break;
        }
      }
      rr += dr; cc += dc;
    }
  }
  // horses
  for (let i = 0; i < 16; i += 2) {
    const dr = KN[i]!; const dc = KN[i + 1]!;
    const hr = tr + dr; const hc = tc + dc;
    if (!inb(hr, hc)) continue;
    const pc = p[hr * COLS + hc]!;
    if (pc != 0 && sideOf(pc) == by && (pc == s * H || pc == -s * H)) {
      const lr = hr + (Math.abs(dr) == 2 ? (dr > 0 ? -1 : 1) : 0);
      const lc = hc + (Math.abs(dc) == 2 ? (dc > 0 ? -1 : 1) : 0);
      if (on(p, lr, lc) == 0) return true;
    }
  }
  // pawns
  const fwd = by == 0 ? -1 : 1;
  const p1 = on(p, tr + fwd, tc); if (p1 == s * P || p1 == -s * P) { if (sideOf(p1) == by) return true; }
  for (let d = -1; d <= 1; d += 2) {
    const rr = tr; const cc = tc + d; const pc = on(p, rr, cc);
    if (pc != 0 && sideOf(pc) == by && (pc == s * P || pc == -s * P)) { const crossed = by == 0 ? rr <= 4 : rr >= 5; if (crossed) return true; }
  }
  // advisors (in attacker's palace)
  for (let i = 0; i < 8; i += 2) { const rr = tr + DD[i]!; const cc = tc + DD[i + 1]!; if (inb(rr, cc)) { const pc = p[rr * COLS + cc]!; if (pc != 0 && sideOf(pc) == by && (pc == s * A || pc == -s * A) && inPalace(by, rr, cc)) return true; } }
  // elephants (attacker's side of the river, eye clear)
  for (let i = 0; i < 8; i += 2) {
    const dr = EL[i]!; const dc = EL[i + 1]!; const rr = tr + dr; const cc = tc + dc;
    if (!inb(rr, cc)) continue;
    const pc = p[rr * COLS + cc]!;
    if (pc != 0 && sideOf(pc) == by && (pc == s * E || pc == -s * E)) {
      const sideOk = by == 0 ? rr >= 5 : rr <= 4;
      if (sideOk && on(p, rr + dr / 2, cc + dc / 2) == 0) return true;
    }
  }
  return false;
}
function sameFileGenerals(p: Int32Array, r1: i32, c1: i32, r2: i32, c2: i32): bool {
  if (c1 != c2) return false;
  const lo = r1 < r2 ? r1 : r2; const hi = r1 < r2 ? r2 : r1;
  for (let r = lo + 1; r < hi; r++) if (p[r * COLS + c1] != 0) return false;
  return true;
}
function findKing(p: Int32Array, side: i32): i32 { const k = side == 0 ? K : -K; for (let i = 0; i < NN; i++) if (p[i] == k) return i; return -1; }
function inCheck(p: Int32Array, side: i32): bool { const ks = findKing(p, side); if (ks < 0) return true; return attacked(p, ks / COLS, ks % COLS, 1 - side); }
function pseudo(p: Int32Array, slot: i32, out: Int32Array): i32 {
  const pc = p[slot]!; if (pc == 0) return 0;
  const side = sideOf(pc); const kind = pc > 0 ? pc : -pc;
  const r = slot / COLS; const c = slot % COLS; let n = 0;
  if (kind == K) {
    for (let d = 0; d < 4; d++) { const rr = r + D4[d * 2]!; const cc = c + D4[d * 2 + 1]!; if (inPalace(side, rr, cc)) { const t = p[rr * COLS + cc]!; if (t == 0 || sideOf(t) != side) out[n++] = rr * COLS + cc; } }
    const fwd = side == 0 ? -1 : 1; let rr = r + fwd;
    while (rr >= 0 && rr < ROWS) { const t = p[rr * COLS + c]!; if (t != 0) { if (sideOf(t) != side && (t == K || t == -K)) out[n++] = rr * COLS + c; break; } rr += fwd; }
  } else if (kind == A) {
    for (let i = 0; i < 8; i += 2) { const rr = r + DD[i]!; const cc = c + DD[i + 1]!; if (inPalace(side, rr, cc)) { const t = p[rr * COLS + cc]!; if (t == 0 || sideOf(t) != side) out[n++] = rr * COLS + cc; } }
  } else if (kind == E) {
    for (let i = 0; i < 8; i += 2) {
      const dr = EL[i]!; const dc = EL[i + 1]!; const rr = r + dr; const cc = c + dc;
      if (!inb(rr, cc)) continue;
      if (side == 0 ? rr < 5 : rr > 4) continue;
      if (on(p, r + dr / 2, c + dc / 2) != 0) continue;
      const t = p[rr * COLS + cc]!; if (t == 0 || sideOf(t) != side) out[n++] = rr * COLS + cc;
    }
  } else if (kind == H) {
    for (let i = 0; i < 16; i += 2) {
      const dr = KN[i]!; const dc = KN[i + 1]!; const rr = r + dr; const cc = c + dc;
      if (!inb(rr, cc)) continue;
      const lr = r + (Math.abs(dr) == 2 ? dr / 2 : 0); const lc = c + (Math.abs(dc) == 2 ? dc / 2 : 0);
      if (on(p, lr, lc) != 0) continue;
      const t = p[rr * COLS + cc]!; if (t == 0 || sideOf(t) != side) out[n++] = rr * COLS + cc;
    }
  } else if (kind == R) {
    for (let d = 0; d < 4; d++) {
      const dr = D4[d * 2]!; const dc = D4[d * 2 + 1]!; let rr = r + dr; let cc = c + dc;
      while (inb(rr, cc)) { const t = p[rr * COLS + cc]!; if (t == 0) out[n++] = rr * COLS + cc; else { if (sideOf(t) != side) out[n++] = rr * COLS + cc; break; } rr += dr; cc += dc; }
    }
  } else if (kind == C) {
    for (let d = 0; d < 4; d++) {
      const dr = D4[d * 2]!; const dc = D4[d * 2 + 1]!; let rr = r + dr; let cc = c + dc; let jumped = false;
      while (inb(rr, cc)) {
        const t = p[rr * COLS + cc]!;
        if (!jumped) { if (t == 0) out[n++] = rr * COLS + cc; else jumped = true; }
        else if (t != 0) { if (sideOf(t) != side) out[n++] = rr * COLS + cc; break; }
        rr += dr; cc += dc;
      }
    }
  } else if (kind == P) {
    const fwd = side == 0 ? -1 : 1;
    const rr = r + fwd;
    if (inb(rr, c)) { const t = p[rr * COLS + c]!; if (t == 0 || sideOf(t) != side) out[n++] = rr * COLS + c; }
    const crossed = side == 0 ? r <= 4 : r >= 5;
    if (crossed) for (let d = -1; d <= 1; d += 2) { const cc = c + d; if (inb(r, cc)) { const t = p[r * COLS + cc]!; if (t == 0 || sideOf(t) != side) out[n++] = r * COLS + cc; } }
  }
  return n;
}
function legalList(p: Int32Array, slot: i32, out: Int32Array): i32 {
  const pc = p[slot]!; if (pc == 0) return 0;
  const side = sideOf(pc);
  const n = pseudo(p, slot, tmpTo);
  let cnt = 0;
  for (let i = 0; i < n; i++) {
    const d = tmpTo[i]!;
    for (let k = 0; k < NN; k++) tmpQ[k] = p[k]!;
    tmpQ[slot] = 0; tmpQ[d] = pc;
    if (!inCheck(tmpQ, side)) out[cnt++] = d;
  }
  return cnt;
}
function anyLegal(p: Int32Array, side: i32): bool {
  const tmp: Int32Array = new Int32Array(32);
  for (let s = 0; s < NN; s++) { const pc = p[s]!; if (pc != 0 && sideOf(pc) == side) if (legalList(p, s, tmp) > 0) return true; }
  return false;
}
export function create(seed: i32, seats: i32): i32 {
  inBump = 65536; G_ = new G();
  for (let i = 0; i < NN; i++) G_.p[i] = 0;
  const back = [ R, H, E, A, K, A, E, H, R ];
  for (let c = 0; c < COLS; c++) { G_.p[0 * COLS + c] = -back[c]!; G_.p[9 * COLS + c] = back[c]!; }
  G_.p[2 * COLS + 1] = -C; G_.p[2 * COLS + 7] = -C; G_.p[7 * COLS + 1] = C; G_.p[7 * COLS + 7] = C;
  for (let i = 0; i < 5; i++) { const c = i * 2; G_.p[3 * COLS + c] = -P; G_.p[6 * COLS + c] = P; }
  G_.actor = 0; G_.over = -2; G_.sel = -1; G_.half = 0;
  return 1;
}
const legalTmp: Int32Array = new Int32Array(64);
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
    if (legalList(G_.p, slot, legalTmp) == 0) return 4;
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
    const cnt = legalList(G_.p, from, legalTmp);
    let ok = false; for (let i = 0; i < cnt; i++) if (legalTmp[i] == to) { ok = true; break; }
    if (!ok) return 7;
    const captured = G_.p[to]!;
    G_.p[to] = pc; G_.p[from] = 0; G_.sel = -1;
    if (captured != 0 && (captured == K || captured == -K)) { G_.over = seat; return 0; }
    const opp = 1 - seat;
    if (!anyLegal(G_.p, opp)) { G_.over = seat; return 0; }
    // 60-move (120 plies) no-capture rule: draw
    G_.half = captured != 0 ? 0 : G_.half + 1;
    if (G_.half >= 120) { G_.over = -1; return 0; }
    G_.actor = opp;
    return 0;
  }
  return 10;
}
function glyphOf(pc: i32): string {
  const k = pc > 0 ? pc : -pc; const red = pc > 0;
  if (k == K) return red ? '帅' : '将';
  if (k == A) return red ? '仕' : '士';
  if (k == E) return red ? '相' : '象';
  if (k == H) return '马';
  if (k == R) return '车';
  if (k == C) return red ? '炮' : '砲';
  return red ? '兵' : '卒';
}
function fx(v: i32): string { const ip = v / 100000; let fp = v % 100000; let s = fp.toString(); while (s.length < 5) s = '0' + s; return ip.toString() + '.' + s; }
export function gview(gid: i32, seat: i32): usize {
  let out = '{"game":"xiangqi","title":"中国象棋","you":' + seat.toString() + ',"seats":[';
  const chk = G_.over == -2 ? inCheck(G_.p, G_.actor) : false;
  for (let s = 0; s < 2; s++) {
    if (s) out += ',';
    out += '{"seat":' + s.toString() + ',"name":"P' + (s + 1).toString() + '","alive":true,"status":["' + (s == 0 ? '红' : '黑') + '"' + (chk && G_.actor == s ? ',"将军!"' : '') + '],"handCount":0,"hand":[]}';
  }
  out += '],"table":[';
  let f = true;
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const sl = r * COLS + c; const pc = G_.p[sl]!; if (pc == 0) continue;
    if (!f) out += ','; f = false;
    const gph = glyphOf(pc);
    out += '{"uid":' + (10000 + sl).toString() + ',"name":"' + gph + '","kind":"piece","color":"' + (pc > 0 ? 'red' : 'black') + '","glyph":"' + gph + '","x":' + fx(((c * 2 + 1) * 100000) / 18) + ',"y":' + fx(((r * 2 + 1) * 100000) / 20) + ',"slot":' + sl.toString() + '}';
  }
  out += '],"cells":[';
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const sl = r * COLS + c; if (sl) out += ',';
    out += '{"uid":' + (sl + 1).toString() + ',"slot":' + sl.toString() + ',"row":' + r.toString() + ',"col":' + c.toString() + (G_.p[sl] != 0 ? ',"occupied":' + (10000 + sl).toString() : '') + '}';
  }
  out += '],"chips":["' + (G_.over != -2 ? '结束' : (G_.actor == 0 ? '轮到 红方（下）' : '轮到 黑方（上）')) + '"' + (chk ? ',"将军"' : '') + '],"turn":{"actor":' + (G_.over == -2 ? G_.actor.toString() : 'null') + ',"step":"' + (G_.sel < 0 ? 'select' : 'move') + '","round":1},"prompt":';
  if (G_.over == -2 && seat >= 0 && G_.actor == seat) {
    if (G_.sel < 0) {
      out += '{"yours":true,"text":"选择要走的棋子","actions":[{"type":"select","label":"选择棋子","select":{"from":"table","min":1,"max":1},"choices":[';
      let fc = true;
      for (let s = 0; s < NN; s++) { const pc = G_.p[s]!; if (pc == 0 || sideOf(pc) != G_.actor) continue; if (legalList(G_.p, s, legalTmp) == 0) continue; if (!fc) out += ','; fc = false; out += (10000 + s).toString(); }
      out += '],"immediate":true}]}';
    } else {
      out += '{"yours":true,"text":"点击目标位置","actions":[{"type":"move","label":"走子","target":{"kind":"slot","targets":[';
      const cnt = legalList(G_.p, G_.sel, legalTmp);
      for (let i = 0; i < cnt; i++) { if (i) out += ','; out += (legalTmp[i]! + 1).toString(); }
      out += ']}},{"type":"cancel","label":"取消"}]}';
    }
  } else out += 'null';
  out += ',"over":';
  out += G_.over == -2 ? 'null' : ('{"winner":' + (G_.over == -1 ? '-1' : G_.over.toString()) + ',"text":"done"}');
  out += '}';
  return putStr(out);
}
