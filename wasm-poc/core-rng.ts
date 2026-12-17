// W1 — AssemblyScript port of the DETERMINISTIC core subset: rng (mulberry32) + move/stat + shuffle.
// Must produce byte-identical results to the TS engine (state.ts) for the same seed/ops. This is the
// foundation the rest of the port builds on.
//
// ABI (JSON over linear memory), same as W0:
//   run(seed:i32, opsPtr:usize) -> usize   // ops = JSON array; returns JSON result
// ops are applied in order; result reports final rng + entity areas/stats so the host can diff vs TS.

let bump: usize = 1024;
export function alloc(len: i32): usize { const p = bump; bump = (bump + (len as usize) + 7) & ~7; return p; }
function putString(s: string): usize {
  const bytes = String.UTF8.encode(s, false);
  const len = bytes.byteLength;
  const p = alloc(4 + len);
  store<u32>(p, len);
  memory.copy(p + 4, changetype<usize>(bytes), len);
  return p;
}
function readString(ptr: usize): string {
  const len = load<u32>(ptr);
  const bytes = new Uint8Array(len);
  memory.copy(changetype<usize>(bytes.buffer), ptr + 4, len);
  return String.UTF8.decode(bytes.buffer);
}

// ---- mulberry32 (identical to TS nextRng) ----
// state.rng is stored as u32; TS does `state.rng += 0x6d2b79f5` in JS number then >>>0.
let rngState: u32 = 0;
function nextRng(): f64 {
  rngState = rngState + <u32>0x6d2b79f5;
  let t: u32 = rngState;
  t = (t ^ (t >>> 15)) * (t | 1);          // imul wraps mod 2^32 automatically for u32
  t = t ^ (t + ((t ^ (t >>> 7)) * (t | 61)));
  return <f64>((t ^ (t >>> 14)) >>> 0) / 4294967296.0;
}
function randInt(n: i32): i32 { return Math.floor(nextRng() * <f64>n) as i32; }

// ---- tiny state: entities with area + one stat 'hp' ----
// encoded ops (JSON): [{"op":"move","id":0,"to":"board"},{"op":"addStat","id":0,"amt":3},
//                      {"op":"shuffle","ids":[1,2,3,4,5]}]
class Ent { id: i32 = 0; area: string = ''; hp: i32 = 0; }
let ents: Ent[] = [];

// minimal JSON-ish parse: we DON'T need a full parser; ops arrive as a simple pipe-separated DSL to keep
// the PoC honest about the hard part (the rules), not JSON. Format: "S:<seed>|M:<id>:<area>|A:<id>:<amt>|H:<id1,id2,...>"
// returns final rng (fixed), entity list, and shuffle order.
export function run(seed: i32, opsPtr: usize): usize {
  bump = 4096; // reset the arena each call (well within the first page) so repeated runs reuse memory
  rngState = seed >>> 0;
  ents = [];
  const ops = readString(opsPtr);
  const parts = ops.split('|');
  let shuffleOut = '';
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const c = p.charAt(0);
    const body = p.substring(2); // skip "X:"
    if (c == 'M') {
      const seg = body.split(':');
      const id = I32.parseInt(seg[0]);
      const area = seg[1];
      let e = findEnt(id); if (e == null) { e = new Ent(); e.id = id; ents.push(e!); }
      e!.area = area;
    } else if (c == 'A') {
      const seg = body.split(':');
      const id = I32.parseInt(seg[0]);
      const amt = I32.parseInt(seg[1]);
      let e = findEnt(id); if (e != null) e!.hp += amt;
    } else if (c == 'H') {
      // shuffle ids with the SAME algorithm as TS shuffle()
      const segs = body.split(',');
      const ids: i32[] = [];
      for (let z = 0; z < segs.length; z++) ids.push(I32.parseInt(segs[z]));
      for (let k = ids.length - 1; k > 0; k--) {
        const j = randInt(k + 1);
        const tmp = ids[k]; ids[k] = ids[j]; ids[j] = tmp;
      }
      let buf = '';
      for (let z = 0; z < ids.length; z++) { if (z) buf += ','; buf += ids[z].toString(); }
      shuffleOut = buf;
    }
  }
  // serialize result
  let out = '{"rng":' + rngState.toString() + ',"ents":[';
  for (let i = 0; i < ents.length; i++) {
    if (i) out += ',';
    out += '{"id":' + ents[i].id.toString() + ',"area":"' + ents[i].area + '","hp":' + ents[i].hp.toString() + '}';
  }
  out += '],"shuffle":"' + shuffleOut + '"}';
  return putString(out);
}
function findEnt(id: i32): Ent | null {
  for (let i = 0; i < ents.length; i++) if (ents[i].id == id) return ents[i];
  return null;
}
