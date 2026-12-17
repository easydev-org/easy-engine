// P1 parity: 斗地主 牌型引擎 — fuzz thousands of random hands against the REAL TS classify().
import { readFileSync } from 'node:fs';
import { classify } from '/disks/easy-engine/engine-ts/dist/cardengine/games/doudizhu.js';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/doudizhu-hand.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function dec(ptr) { const mem = ex.memory; const len = new DataView(mem.buffer).getUint32(ptr, true); return new TextDecoder().decode(new Uint8Array(mem.buffer, ptr + 4, len)); }

let seed = 12345; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
let pass = 0, fail = 0; const fails = [];
const N = 4000;
for (let t = 0; t < N; t++) {
  const len = 1 + Math.floor(rnd() * 8);
  const vals = []; for (let i = 0; i < len; i++) vals.push(3 + Math.floor(rnd() * 13)); // 3..15
  // occasionally a rocket
  if (rnd() < 0.05) { vals.length = 0; vals.push(16, 17); }
  const csv = vals.join(',');
  const ts = classify([...vals].sort((a, b) => a - b));
  const w = JSON.parse(dec(ex.classifyCsv(put(csv))));
  const tsNorm = ts ? { type: ts.type, rank: ts.rank, len: ts.len, size: ts.size } : null;
  const ok = JSON.stringify(tsNorm) === JSON.stringify(w);
  if (ok) pass++; else if (fails.length < 8) fails.push({ vals: csv, ts: tsNorm, wasm: w });
  else fail++;
}
for (const f of fails) { console.log('X', f.vals, 'ts=', JSON.stringify(f.ts), 'wasm=', JSON.stringify(f.wasm)); fail++; }
console.log(fail === 0 ? `P1-DOUDIZHU-HAND PASS (${pass}/${pass + fail})` : `P1-DOUDIZHU-HAND FAIL (${fail}/${pass + fail})`);
process.exit(fail === 0 ? 0 : 1);
