// P1 — 德州扑克 牌力评估 (evalHand, best 5 of N) as one .wasm. Fuzz-compared to the TS evalHand.
// Input CSV: "v:suit,v:suit,..." where v=2..14, suit=0..3. Output JSON array of comparison keys.
let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump += len; return p; }
class Ret { data: StaticArray<u8> = new StaticArray<u8>(65536); }
const RET = new Ret();
function putStr(s: string): usize { const b = String.UTF8.encode(s, false); const len = b.byteLength; const p = changetype<usize>(RET.data); store<u32>(p, len); memory.copy(p + 4, changetype<usize>(b), len); return p; }
function readStr(ptr: usize): string { const len = load<u32>(ptr); const b = new Uint8Array(len); memory.copy(changetype<usize>(b.buffer), ptr + 4, len); return String.UTF8.decode(b.buffer); }
function sortDesc(a: i32[]): void { for (let i = 1; i < a.length; i++) { const x = a[i]; let j = i - 1; while (j >= 0 && a[j] < x) { a[j + 1] = a[j]; j--; } a[j + 1] = x; } }
function has(arr: i32[], v: i32): bool { for (let i = 0; i < arr.length; i++) if (arr[i] == v) return true; return false; }
function uniqDesc(a: i32[]): i32[] { const s = a.slice(0); sortDesc(s); const o: i32[] = []; for (let i = 0; i < s.length; i++) if (i == 0 || s[i] != s[i - 1]) o.push(s[i]); return o; }
function straightHigh(arr: i32[]): i32 {
  const s = uniqDesc(arr); let run = 1;
  for (let i = 1; i < s.length; i++) { if (s[i] == s[i - 1] - 1) run++; else run = 1; if (run >= 5) return s[i - 1]; }
  if (has(s, 14) && has(s, 5) && has(s, 4) && has(s, 3) && has(s, 2)) return 5;
  return 0;
}

export function evalCsv(ptr: usize): usize {
  inBump = 65536;
  const raw = readStr(ptr); const parts = raw.split(','); const vs: i32[] = []; const suits: i32[] = [];
  for (let i = 0; i < parts.length; i++) { if (!parts[i].length) continue; const kv = parts[i].split(':'); vs.push(I32.parseInt(kv[0])); suits.push(I32.parseInt(kv[1])); }
  // flush: any suit with >=5 cards
  let flush: i32[] | null = null;
  for (let s = 0; s < 4; s++) { const sc: i32[] = []; for (let i = 0; i < vs.length; i++) if (suits[i] == s) sc.push(vs[i]); if (sc.length >= 5) { sortDesc(sc); flush = sc; } }
  const uniq = uniqDesc(vs);
  const sf = flush != null ? straightHigh(flush!) : 0;
  if (sf != 0) return out([8, sf]);
  // groups by count desc, value desc
  const vals = uniqDesc(vs); const cnts: i32[] = [];
  for (let i = 0; i < vals.length; i++) { let c = 0; for (let j = 0; j < vs.length; j++) if (vs[j] == vals[i]) c++; cnts.push(c); }
  // order indices by count desc, value desc
  const idx: i32[] = []; for (let i = 0; i < vals.length; i++) idx.push(i);
  for (let i = 1; i < idx.length; i++) { const x = idx[i]; let j = i - 1; while (j >= 0 && (cnts[idx[j]] < cnts[x] || (cnts[idx[j]] == cnts[x] && vals[idx[j]] < vals[x]))) { idx[j + 1] = idx[j]; j--; } idx[j + 1] = x; }
  const sh = straightHigh(vs); if (sh != 0) return out([4, sh]);
  if (flush != null) return out([5, flush![0], flush![1], flush![2], flush![3], flush![4]]);
  // quad?
  let quadV = -1; for (let i = 0; i < idx.length; i++) if (cnts[idx[i]] == 4) { quadV = vals[idx[i]]; break; }
  if (quadV >= 0) { let kick = 0; for (let i = 0; i < idx.length; i++) if (vals[idx[i]] != quadV) { kick = vals[idx[i]]; break; } return out([7, quadV, kick]); }
  const trips: i32[] = []; const pairs: i32[] = [];
  for (let i = 0; i < idx.length; i++) { if (cnts[idx[i]] == 3) trips.push(vals[idx[i]]); else if (cnts[idx[i]] == 2) pairs.push(vals[idx[i]]); }
  if (trips.length >= 2) return out([6, trips[0], trips[1]]);
  if (trips.length == 1 && pairs.length >= 1) return out([6, trips[0], pairs[0]]);
  if (pairs.length >= 2) { let k = 0; for (let i = 0; i < uniq.length; i++) if (uniq[i] != pairs[0] && uniq[i] != pairs[1]) { k = uniq[i]; break; } return out([2, pairs[0], pairs[1], k]); }
  if (trips.length == 1) { const rest: i32[] = []; for (let i = 0; i < uniq.length && rest.length < 2; i++) if (uniq[i] != trips[0]) rest.push(uniq[i]); return out([3, trips[0], rest.length > 0 ? rest[0] : 0, rest.length > 1 ? rest[1] : 0]); }
  if (pairs.length == 1) { const rest: i32[] = []; for (let i = 0; i < uniq.length && rest.length < 3; i++) if (uniq[i] != pairs[0]) rest.push(uniq[i]); return out([1, pairs[0], rest.length > 0 ? rest[0] : 0, rest.length > 1 ? rest[1] : 0, rest.length > 2 ? rest[2] : 0]); }
  const hi: i32[] = [0]; for (let i = 0; i < uniq.length && i < 5; i++) hi.push(uniq[i]); return out(hi);
}
function out(arr: i32[]): usize { let s = '['; for (let i = 0; i < arr.length; i++) { if (i) s += ','; s += arr[i].toString(); } s += ']'; return putStr(s); }
