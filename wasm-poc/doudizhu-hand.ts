// P1 — 斗地主 牌型引擎 (classify + beats) as one .wasm. The hand-type logic is the hard part; port it and
// fuzz-compare against the TS `classify`/`beats` over random hands. Values: 3..15 (3..2), 16=小王,17=大王.
// ABI: classify(ptrCsv) -> ptr JSON {type,rank,len,size}|null ; beats(csvPlay,csvLast) -> 1/0.
let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump += len; return p; }
class Ret { data: StaticArray<u8> = new StaticArray<u8>(131072); }
const RET = new Ret();
function putStr(s: string): usize { const b = String.UTF8.encode(s, false); const len = b.byteLength; const p = changetype<usize>(RET.data); store<u32>(p, len); memory.copy(p + 4, changetype<usize>(b), len); return p; }
function readStr(ptr: usize): string { const len = load<u32>(ptr); const b = new Uint8Array(len); memory.copy(changetype<usize>(b.buffer), ptr + 4, len); return String.UTF8.decode(b.buffer); }
function parseVals(s: string): i32[] { const out: i32[] = []; const parts = s.split(','); for (let i = 0; i < parts.length; i++) if (parts[i].length) out.push(I32.parseInt(parts[i])); return out; }

class Play { type: string = ''; rank: i32 = 0; len: i32 = 0; size: i32 = 0; ok: bool = false; }

function classify(valsIn: i32[]): Play {
  const p = new Play();
  const vals = valsIn.slice(0);
  for (let i = 1; i < vals.length; i++) { const x = vals[i]; let j = i - 1; while (j >= 0 && vals[j] > x) { vals[j + 1] = vals[j]; j--; } vals[j + 1] = x; }
  const n = vals.length; if (n == 0) return p;
  // counts per rank -> groups sorted by count desc then value asc
  const uniq: i32[] = []; const cnt: i32[] = [];
  for (let i = 0; i < n; i++) { let found = -1; for (let j = 0; j < uniq.length; j++) if (uniq[j] == vals[i]) { found = j; break; } if (found < 0) { uniq.push(vals[i]); cnt.push(1); } else cnt[found]++; }
  // groups: build index order by (count desc, value asc)
  const idx: i32[] = []; for (let i = 0; i < uniq.length; i++) idx.push(i);
  for (let i = 1; i < idx.length; i++) { const x = idx[i]; let j = i - 1; while (j >= 0 && (cnt[idx[j]] < cnt[x] || (cnt[idx[j]] == cnt[x] && uniq[idx[j]] > uniq[x]))) { idx[j + 1] = idx[j]; j--; } idx[j + 1] = x; }
  const maxCount = cnt[idx[0]]; const ranks: i32[] = []; for (let i = 0; i < idx.length; i++) ranks.push(uniq[idx[i]]);
  if (n == 1) { p.type = 'single'; p.rank = vals[0]; p.len = 1; p.size = 1; p.ok = true; return p; }
  if (n == 2 && maxCount == 2) { p.type = 'pair'; p.rank = ranks[0]; p.len = 1; p.size = 2; p.ok = true; return p; }
  if (n == 3 && maxCount == 3) { p.type = 'triple'; p.rank = ranks[0]; p.len = 1; p.size = 3; p.ok = true; return p; }
  if (n == 4 && maxCount == 4) { p.type = 'bomb'; p.rank = ranks[0]; p.len = 1; p.size = 4; p.ok = true; return p; }
  if (n == 2 && vals[0] == 16 && vals[1] == 17) { p.type = 'rocket'; p.rank = 99; p.len = 1; p.size = 2; p.ok = true; return p; }
  if (n == 4 && maxCount == 3) { p.type = 'triple1'; p.rank = idx[0] >= 0 ? uniq[idx[0]] : 0; p.len = 1; p.size = 4; p.ok = true; return p; }
  if (n == 5 && maxCount == 3 && cnt[idx[1]] == 2) { p.type = 'triple2'; p.rank = uniq[idx[0]]; p.len = 1; p.size = 5; p.ok = true; return p; }
  if (n >= 5 && maxCount == 1 && vals[n - 1] <= 14 && vals[n - 1] - vals[0] == n - 1) { p.type = 'straight'; p.rank = vals[n - 1]; p.len = n; p.size = n; p.ok = true; return p; }
  // pair straight: all counts 2, consecutive, >=3 pairs, top <= 14
  { let allTwo = true; for (let i = 0; i < idx.length; i++) if (cnt[i] != 2) allTwo = false;
    if (n >= 6 && n % 2 == 0 && allTwo && ranks.length >= 3 && ranks[0] <= 14 && ranks[ranks.length - 1] - ranks[0] == ranks.length - 1) { p.type = 'pairstraight'; p.rank = ranks[ranks.length - 1]; p.len = ranks.length; p.size = n; p.ok = true; return p; } }
  // four-with-two
  { let quad = -1; for (let i = 0; i < idx.length; i++) if (cnt[idx[i]] == 4) { quad = uniq[idx[i]]; break; }
    if (quad >= 0) {
      const rest: i32[] = []; for (let i = 0; i < vals.length; i++) if (vals[i] != quad) rest.push(vals[i]);
      if (n == 6 && rest.length == 2) { p.type = 'four2single'; p.rank = quad; p.len = 1; p.size = 6; p.ok = true; return p; }
      if (n == 8 && rest.length == 4 && rest[0] == rest[1] && rest[2] == rest[3] && rest[0] != rest[2]) { p.type = 'four2pair'; p.rank = quad; p.len = 1; p.size = 8; p.ok = true; return p; }
    } }
  // airplane: 2+ consecutive triples (rank <= 14), optional wings
  { const triples: i32[] = []; for (let i = 0; i < idx.length; i++) if (cnt[idx[i]] >= 3) triples.push(uniq[idx[i]]);
    for (let i = 1; i < triples.length; i++) { const x = triples[i]; let j = i - 1; while (j >= 0 && triples[j] > x) { triples[j + 1] = triples[j]; j--; } triples[j + 1] = x; }
    let bestStart = -1, bestLen = 0; let runStart = -1, runLen = 0; let prev = -999;
    for (let i = 0; i < triples.length; i++) { const t = triples[i]; if (t > 14) { runLen = 0; continue; } if (runLen > 0 && t == prev + 1) { runLen++; } else { runLen = 1; runStart = i; } prev = t; if (runLen > bestLen) { bestLen = runLen; bestStart = runStart; } }
    if (bestLen >= 2) {
      const runVals: i32[] = []; for (let i = 0; i < bestLen; i++) runVals.push(triples[bestStart + i]);
      const core = bestLen * 3;
      const topRank = runVals[bestLen - 1];
      if (n == core) { p.type = 'airplane'; p.rank = topRank; p.len = bestLen; p.size = n; p.ok = true; return p; }
      // wings = cards not in the triple ranks
      const wings: i32[] = []; for (let i = 0; i < vals.length; i++) { let inRun = false; for (let k = 0; k < runVals.length; k++) if (vals[i] == runVals[k]) { inRun = true; break; } if (!inRun) wings.push(vals[i]); }
      if (n == core + bestLen && wings.length == bestLen) { p.type = 'airplane1'; p.rank = topRank; p.len = bestLen; p.size = n; p.ok = true; return p; }
      if (n == core + bestLen * 2 && wings.length == bestLen * 2) {
        // wings must be pairs
        let ok = true; for (let i = 0; i < wings.length; i += 2) if (wings[i] != wings[i + 1]) { ok = false; break; }
        if (ok) { p.type = 'airplane2'; p.rank = topRank; p.len = bestLen; p.size = n; p.ok = true; return p; }
      }
    } }
  return p; // ok=false
}

export function classifyCsv(ptr: usize): usize {
  inBump = 65536; // reset arena per call (repeated calls)
  const pl = classify(parseVals(readStr(ptr)));
  if (!pl.ok) return putStr('null');
  return putStr('{"type":"' + pl.type + '","rank":' + pl.rank.toString() + ',"len":' + pl.len.toString() + ',"size":' + pl.size.toString() + '}');
}

function beatsPl(a: Play, b: Play): bool {
  if (!a.ok) return false; if (!b.ok) return true;
  if (a.type == 'rocket') return true;
  if (b.type == 'rocket') return false;
  if (a.type == 'bomb' && b.type != 'bomb') return true;
  if (b.type == 'bomb' && a.type != 'bomb') return false;
  if (a.type != b.type || a.len != b.len) return false;
  return a.rank > b.rank;
}
export function beatsCsv(playPtr: usize, lastPtr: usize): i32 {
  inBump = 65536;
  return beatsPl(classify(parseVals(readStr(playPtr))), classify(parseVals(readStr(lastPtr)))) ? 1 : 0;
}
