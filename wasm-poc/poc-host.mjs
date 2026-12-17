// W0 PoC host — load a game .wasm and drive it through the ABI (JSON-over-linear-memory), the same way
// the client / server / LAN host will. Proves instantiate + alloc + create/intent/view works in Node.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = process.argv[2] || path.join(here, 'poc.wasm');

function decodeStr(mem, ptr) {
  const view = new DataView(mem.buffer);
  const len = view.getUint32(ptr, true);
  const bytes = new Uint8Array(mem.buffer, ptr + 4, len);
  return new TextDecoder().decode(bytes);
}
function encodeStr(mem, alloc, s) {
  const bytes = new TextEncoder().encode(s);
  const ptr = alloc(4 + bytes.length);
  const view = new DataView(mem.buffer);
  view.setUint32(ptr, bytes.length, true);
  new Uint8Array(mem.buffer, ptr + 4, bytes.length).set(bytes);
  return ptr;
}

const bytes = readFileSync(wasmPath);
const imports = { env: { abort: (msg, file, line, col) => { throw new Error('wasm abort: ' + msg + ' @' + line + ':' + col); } } };
const { instance } = await WebAssembly.instantiate(bytes, imports);
const ex = instance.exports;
const mem = ex.memory;

const gid = ex.create(42, 2);
const ptr = encodeStr(mem, ex.alloc, '{"type":"draw"}');
const rc = ex.intent(gid, 0, ptr);
const viewPtr = ex.view(gid, 1);
const viewJson = decodeStr(mem, viewPtr);
console.log('create ->', gid, '| intent rc ->', rc, '| view ->', viewJson);

const ok = rc === 0 && JSON.parse(viewJson).game === 'poc';
console.log(ok ? 'W0 PASS' : 'W0 FAIL');
process.exit(ok ? 0 : 1);
