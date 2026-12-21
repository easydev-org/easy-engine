// P1 — Connect Four (四子棋) as one .wasm. 7×6; drop a disc into a column (lands at the lowest empty
// cell); 4 in a row wins. ABI: create / intent({"type":"drop","target":cellUid}) / gview.
let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump += len; return p; }
class Ret { data: StaticArray<u8> = new StaticArray<u8>(131072); }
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
const COLS: i32 = 7; const ROWS: i32 = 6; const NN: i32 = 42;
class G { b: Int32Array = new Int32Array(NN); actor: i32 = 0; over: i32 = -2; }
let G_ = new G();
function at(r: i32, c: i32): i32 { if (r < 0 || r >= ROWS || c < 0 || c >= COLS) return -1; return G_.b[r * COLS + c]; }
function landRow(c: i32): i32 { for (let r = ROWS - 1; r >= 0; r--) if (G_.b[r * COLS + c] == 0) return r; return -1; }
function four(r: i32, c: i32, me: i32): bool {
  for (let d = 0; d < 4; d++) {
    let dr = 0; let dc = 0;
    if (d == 0) { dr = 0; dc = 1; } else if (d == 1) { dr = 1; dc = 0; } else if (d == 2) { dr = 1; dc = 1; } else { dr = 1; dc = -1; }
    let n = 1;
    for (let s = 1; s >= -1; s -= 2) { let rr = r + dr * s; let cc = c + dc * s; while (at(rr, cc) == me) { n++; rr += dr * s; cc += dc * s; } }
    if (n >= 4) return true;
  }
  return false;
}
export function create(seed: i32, seats: i32): i32 { inBump = 65536; G_ = new G(); for (let i = 0; i < NN; i++) G_.b[i] = 0; G_.actor = 0; G_.over = -2; return 1; }
export function intent(gid: i32, seat: i32, msgPtr: usize): i32 {
  inBump = 65536; // reset input arena (host writes the next message at 65536)
  if (G_.over != -2) return 9;
  if (G_.actor != seat) return 1;
  const raw = readStr(msgPtr);
  const type = getStr(raw, 'type');
  if (type != 'drop' && type != 'place') return 5;
  let slot = -1;
  if (raw.indexOf('"target"') >= 0) slot = getInt(raw, 'target', -1) - 1;
  else if (raw.indexOf('"slot"') >= 0) slot = getInt(raw, 'slot', -1);
  else if (raw.indexOf('"col"') >= 0) { const c = getInt(raw, 'col', -1); if (c >= 0 && c < COLS) { const r = landRow(c); if (r >= 0) slot = r * COLS + c; } }
  if (slot < 0 || slot >= NN) return 2;
  const c = slot % COLS; const lr = landRow(c);
  if (lr < 0) return 6; // column full
  const me = seat + 1; const r = lr; slot = lr * COLS + c;
  G_.b[slot] = me;
  if (four(r, c, me)) { G_.over = seat; return 0; }
  let full = true; for (let i = 0; i < NN; i++) if (G_.b[i] == 0) { full = false; break; }
  if (full) { G_.over = -1; return 0; }
  G_.actor = 1 - seat;
  return 0;
}
export function gview(gid: i32, seat: i32): usize {
  let out = '{"game":"connect4","title":"四子棋","you":' + seat.toString() + ',"seats":[';
  let a = 0; let w = 0;
  for (let i = 0; i < NN; i++) { if (G_.b[i] == 1) a++; else if (G_.b[i] == 2) w++; }
  for (let s = 0; s < 2; s++) {
    if (s) out += ',';
    out += '{"seat":' + s.toString() + ',"name":"P' + (s + 1).toString() + '","alive":true,"status":["' + (s == 0 ? '黑 ●' : '白 ○') + '","' + (s == 0 ? a : w).toString() + '"],"handCount":0,"hand":[]}';
  }
  out += '],"table":[';
  let f = true;
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const v = G_.b[r * COLS + c]; if (v == 0) continue;
    if (!f) out += ','; f = false;
    const sl = r * COLS + c; const gph = v == 1 ? '●' : '○';
    out += '{"uid":' + (10000 + sl).toString() + ',"name":"' + gph + '","kind":"piece","color":"' + (v == 1 ? 'black' : 'white') + '","glyph":"' + gph + '","x":' + fx100000(((c * 2 + 1) * 100000) / 14) + ',"y":' + fx100000(((r * 2 + 1) * 100000) / 12) + ',"slot":' + sl.toString() + '}';
  }
  out += '],"cells":[';
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const sl = r * COLS + c; if (sl) out += ',';
    const v = G_.b[sl];
    out += '{"uid":' + (sl + 1).toString() + ',"slot":' + sl.toString() + ',"row":' + r.toString() + ',"col":' + c.toString() + (v != 0 ? ',"occupied":' + (10000 + sl).toString() : '') + '}';
  }
  out += '],"chips":["黑 ' + a.toString() + '","白 ' + w.toString() + '","';
  out += G_.over != -2 ? '结束' : ('轮到 ' + (G_.actor == 0 ? '黑' : '白'));
  out += '"],"turn":{"actor":' + (G_.over == -2 ? G_.actor.toString() : 'null') + ',"step":"drop","round":1},"prompt":';
  if (G_.over == -2 && seat >= 0 && G_.actor == seat) {
    out += '{"yours":true,"text":"点击一列（落点）放入棋子","actions":[{"type":"drop","label":"放入","target":{"kind":"slot","targets":[';
    let ft = true;
    for (let c = 0; c < COLS; c++) { const r = landRow(c); if (r < 0) continue; if (!ft) out += ','; ft = false; out += (r * COLS + c + 1).toString(); }
    out += ']}}]}';
  } else out += 'null';
  out += ',"over":';
  out += G_.over == -2 ? 'null' : ('{"winner":' + (G_.over == -1 ? '-1' : G_.over.toString()) + ',"text":"done"}');
  out += '}';
  return putStr(out);
}
function fx100000(v: i32): string {
  const ip = v / 100000; let fp = v % 100000; let s = fp.toString(); while (s.length < 5) s = '0' + s;
  return ip.toString() + '.' + s;
}
