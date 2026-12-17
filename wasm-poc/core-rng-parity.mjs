// W1 parity harness (robust): same seed+ops through TS rng/shuffle and the AS .wasm; compare.
import { readFileSync } from 'node:fs';
import { nextRng } from '/disks/easy-engine/engine-ts/dist/cardengine/state.js';

const wasmPath = process.argv[2] || '/disks/easy-engine/wasm-poc/core-rng.wasm';
const bytes = readFileSync(wasmPath);
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('wasm abort'); } } });
const ex = instance.exports;

function runWasm(seed, ops) {
  const mem = ex.memory; // live memory object
  const b = new TextEncoder().encode(ops);
  const p = ex.alloc(4 + b.length);
  new DataView(mem.buffer).setUint32(p, b.length, true);
  new Uint8Array(mem.buffer, p + 4, b.length).set(b);
  const rp = ex.run(seed, p);
  const len = new DataView(mem.buffer).getUint32(rp, true);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len)));
}

let pass = 0, fail = 0;
for (const seed of [1, 42, 12345, 999999, 7]) {
  const ids0 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const tsIds = [...ids0];
  const tsRng = { rng: seed >>> 0 };
  for (let k = tsIds.length - 1; k > 0; k--) { const j = Math.floor(nextRng(tsRng) * (k + 1)); [tsIds[k], tsIds[j]] = [tsIds[j], tsIds[k]]; }
  const tsFinalRng = tsRng.rng >>> 0;

  const res = runWasm(seed, `S:${seed}|M:1:board|A:1:3|H:${ids0.join(',')}`);
  const okShuffle = res.shuffle === tsIds.join(',');
  const okRng = res.rng === tsFinalRng;
  const okEnt = res.ents?.length === 1 && res.ents[0].area === 'board' && res.ents[0].hp === 3;
  console.log(`seed ${seed}: shuffle ${okShuffle ? 'ok' : 'X'} | rng ${okRng ? 'ok' : 'X'} | entity ${okEnt ? 'ok' : 'X'}`);
  if (okShuffle && okRng && okEnt) pass++; else fail++;
}
console.log(fail === 0 ? `W1 PASS (${pass}/${pass + fail})` : `W1 FAIL (${fail})`);
process.exit(fail === 0 ? 0 : 1);
