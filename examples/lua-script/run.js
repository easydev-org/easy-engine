// Drive a wasm32-wasip1 Lua VM module from JS: pass a script, read its printed output + int result.
// The "script VM as a module over a narrow boundary" shape (phase-1 Lua adapter): the Rust-built
// Lua VM is a wasm module; JS feeds it a script and reads back what it printed + returned.
// (An i64 export arrives as BigInt in JS.)
const { WASI } = require('node:wasi');
const fs = require('fs');

const WASM = process.argv[2] || 'target/wasm32-wasip1/release/poc_embed.wasm';
const SCRIPT = process.argv[3] || '/tmp/game.lua';
const EXPECT = process.argv[4] ? BigInt(process.argv[4]) : 150n;

const wasi = new WASI({ version: 'preview1', args: [], env: {}, preopens: {} });
const mod = new WebAssembly.Module(fs.readFileSync(WASM));
const inst = new WebAssembly.Instance(mod, { wasi_snapshot_preview1: wasi.wasiImport });
wasi.initialize(inst); // reactor (library) module

const src = fs.readFileSync(SCRIPT);
const pages = Math.ceil(src.length / 65536) + 1;
inst.exports.memory.grow(pages);
const base = inst.exports.memory.buffer.byteLength - pages * 65536;
new Uint8Array(inst.exports.memory.buffer).set(src, base);

const r = inst.exports.run_script(base, src.length);
const len = inst.exports.out_len();
const ptr = inst.exports.out_ptr();
const out = Buffer.from(new Uint8Array(inst.exports.memory.buffer).subarray(ptr, ptr + len)).toString('utf8');

console.log('Lua printed:', JSON.stringify(out.trimEnd()));
console.log('Lua returned:', r.toString());
console.log(r === EXPECT ? 'PASS: Lua script ran inside a Rust-built wasm module, result = ' + r : 'FAIL (want ' + EXPECT + ')');
process.exit(r === EXPECT ? 0 : 1);
