// P1 parity: Hold'em evalHand — fuzz random 5-7 card hands against the REAL TS evalHand.
import { readFileSync } from 'node:fs';
import { evalHand } from '/disks/easy-engine/engine-ts/dist/cardengine/games/holdem.js';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/poker-eval.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function dec(ptr) { const mem = ex.memory; const len = new DataView(mem.buffer).getUint32(ptr, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, ptr + 4, len))); }
const SUITS = ['s', 'h', 'd', 'c'];
let seed = 99991; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
let pass = 0, fail = 0; const fails = [];
for (let t = 0; t < 4000; t++) {
  const len = 5 + Math.floor(rnd() * 3); // 5..7 cards
  const cards = []; for (let i = 0; i < len; i++) cards.push({ v: 2 + Math.floor(rnd() * 13), suit: SUITS[Math.floor(rnd() * 4)] });
  const csv = cards.map((c) => c.v + ':' + SUITS.indexOf(c.suit)).join(',');
  const ts = evalHand(cards);
  const w = dec(ex.evalCsv(put(csv)));
  const ok = JSON.stringify(ts) === JSON.stringify(w);
  if (ok) pass++; else if (fails.length < 6) fails.push({ csv, ts, w });
}
for (const f of fails) console.log('X', f.csv, 'ts=', JSON.stringify(f.ts), 'wasm=', JSON.stringify(f.w));
fail += fails.length;
console.log(fail === 0 ? `P1-POKER-EVAL PASS (${pass}/${pass + fail})` : `P1-POKER-EVAL FAIL (${fail})`);
process.exit(fail === 0 ? 0 : 1);
