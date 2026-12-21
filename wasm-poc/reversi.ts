// P1 — Reversi (黑白棋) as one .wasm (AssemblyScript). 8×8; Black (0) first; bracket & flip; pass when
// no legal move; more discs wins. ABI: create / intent({"type":"place","target":cellUid}) / gview.
// board: i32[64] 0 empty, 1 black, 2 white; cellUid = slot+1.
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
const N: i32 = 8; const NN: i32 = 64;
const DR: StaticArray<i32> = [ -1, -1, -1, 0, 0, 1, 1, 1 ];
const DC: StaticArray<i32> = [ -1, 0, 1, -1, 1, -1, 0, 1 ];
class G { b: Int32Array = new Int32Array(NN); actor: i32 = 0; over: i32 = -2; } // over -2 playing, -1 draw, else seat
let G_ = new G();
function at(r: i32, c: i32): i32 { if (r < 0 || r >= N || c < 0 || c >= N) return -1; return G_.b[r * N + c]; }
function flipsCount(r: i32, c: i32, me: i32): i32 {
  if (at(r, c) != 0) return 0;
  const opp = 3 - me; let total = 0;
  for (let d = 0; d < 8; d++) {
    const dr = DR[d]!; const dc = DC[d]!; let n = 0; let rr = r + dr; let cc = c + dc;
    while (at(rr, cc) == opp) { n++; rr += dr; cc += dc; }
    if (n > 0 && at(rr, cc) == me) total += n;
  }
  return total;
}
function legalCount(me: i32): i32 { let n = 0; for (let i = 0; i < NN; i++) if (G_.b[i] == 0 && flipsCount(i / N, i % N, me) > 0) n++; return n; }
function counts(me: i32): i32 { let n = 0; for (let i = 0; i < NN; i++) if (G_.b[i] == me) n++; return n; }
export function create(seed: i32, seats: i32): i32 {
  inBump = 65536; G_ = new G();
  for (let i = 0; i < NN; i++) G_.b[i] = 0;
  G_.b[3 * N + 3] = 2; G_.b[3 * N + 4] = 1; G_.b[4 * N + 3] = 1; G_.b[4 * N + 4] = 2;
  G_.actor = 0; G_.over = -2;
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
  if (raw.indexOf('"target"') >= 0) slot = getInt(raw, 'target', -1) - 1;
  else if (raw.indexOf('"slot"') >= 0) slot = getInt(raw, 'slot', -1);
  if (slot < 0 || slot >= NN) return 2;
  const r = slot / N; const c = slot % N; const me = seat + 1; const opp = 3 - me;
  if (G_.b[slot] != 0) return 3;
  if (flipsCount(r, c, me) == 0) return 4;
  G_.b[slot] = me;
  for (let d = 0; d < 8; d++) {
    const dr = DR[d]!; const dc = DC[d]!; let rr = r + dr; let cc = c + dc; const line: i32[] = [];
    while (at(rr, cc) == opp) { line.push(rr * N + cc); rr += dr; cc += dc; }
    if (line.length > 0 && at(rr, cc) == me) for (let i = 0; i < line.length; i++) G_.b[line[i]] = me;
  }
  if (legalCount(opp) > 0) G_.actor = 1 - seat;
  else if (legalCount(me) > 0) G_.actor = seat;
  else { const a = counts(1); const w = counts(2); G_.over = a == w ? -1 : (a > w ? 0 : 1); }
  return 0;
}
function gyph(v: i32): string { return v == 1 ? '●' : '○'; }
export function gview(gid: i32, seat: i32): usize {
  let out = '{"game":"reversi","title":"黑白棋","you":' + seat.toString() + ',"seats":[';
  const bk = counts(1); const wt = counts(2);
  for (let s = 0; s < 2; s++) {
    if (s) out += ',';
    out += '{"seat":' + s.toString() + ',"name":"P' + (s + 1).toString() + '","alive":true,"status":["' + (s == 0 ? '黑 ●' : '白 ○') + '","' + (s == 0 ? bk : wt).toString() + '"],"handCount":0,"hand":[]}';
  }
  out += '],"table":[';
  let f = true;
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    const v = G_.b[r * N + c]; if (v == 0) continue;
    if (!f) out += ','; f = false;
    const sl = r * N + c;
    out += '{"uid":' + (10000 + sl).toString() + ',"name":"' + gyph(v) + '","kind":"piece","color":"' + (v == 1 ? 'black' : 'white') + '","glyph":"' + gyph(v) + '","x":' + fx100000(((c * 2 + 1) * 100000) / 16) + ',"y":' + fx100000(((r * 2 + 1) * 100000) / 16) + ',"slot":' + sl.toString() + '}';
  }
  out += '],"cells":[';
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    const sl = r * N + c; if (sl) out += ',';
    out += '{"uid":' + (sl + 1).toString() + ',"slot":' + sl.toString() + ',"row":' + r.toString() + ',"col":' + c.toString() + (G_.b[sl] != 0 ? ',"occupied":' + (10000 + sl).toString() : '') + '}';
  }
  out += '],"chips":["黑 ' + bk.toString() + '","白 ' + wt.toString() + '","';
  out += G_.over != -2 ? '结束' : ('轮到 ' + (G_.actor == 0 ? '黑' : '白'));
  out += '"],"turn":{"actor":' + (G_.over == -2 ? G_.actor.toString() : 'null') + ',"step":"place","round":1},"prompt":';
  if (G_.over == -2 && seat >= 0 && G_.actor == seat) {
    out += '{"yours":true,"text":"点击一个可落子的空位（会夹住并翻转对方棋子）","actions":[{"type":"place","label":"落子","target":{"kind":"slot","targets":[';
    let ft = true; const me = seat + 1;
    for (let i = 0; i < NN; i++) { if (G_.b[i] != 0) continue; if (flipsCount(i / N, i % N, me) == 0) continue; if (!ft) out += ','; ft = false; out += (i + 1).toString(); }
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
