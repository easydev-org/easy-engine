// W2 — AssemblyScript port of the RESOLUTION PIPELINE ordering:
//   replacement (rewrite/cancel) → raw mutation → triggers (depth-first, depth+1) → SBA (deaths, which fire
//   death triggers). This is the behavioural heart; if the ordering matches TS byte-for-byte, the rest is
//   mechanical. Closures become an id-keyed REGISTRY of a few named behaviours (AS has no closures).
//
// Scenario driver: run(scenarioPtr) applies a fixed script and returns a trace + final state as JSON, to be
// diffed against the TS engine running the SAME scenario with real closures.

// input buffer: host writes into a fixed arena the module exposes via alloc (kept small & dedicated)
let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump = inBump + (len as usize); return p; }
// a static RETURN buffer (separate region) for the [u32 len][utf8] result — no runtime-allocator collision.
class Ret { data: StaticArray<u8> = new StaticArray<u8>(262144); ptr: usize = 0; }
const RET = new Ret();
function retInit(): void { RET.ptr = changetype<usize>(RET.data); }
function putStr(s: string): usize {
  const b = String.UTF8.encode(s, false); const len = b.byteLength;
  store<u32>(RET.ptr, len); memory.copy(RET.ptr + 4, changetype<usize>(b), len);
  return RET.ptr;
}
function readStr(ptr: usize): string { const len = load<u32>(ptr); const b = new Uint8Array(len); memory.copy(changetype<usize>(b.buffer), ptr + 4, len); return String.UTF8.decode(b.buffer); }

const MAX_DEPTH = 32;

class E {
  id: i32 = 0; area: string = 'board'; maxHp: i32 = 1; damage: i32 = 0;
  triggers: i32[] = [];      // named behaviour ids to run on 'damage'
  deathTriggers: i32[] = [];  // named behaviour ids to run on 'death'
  replaceHalve: bool = false; // if true, incoming damage is halved (replacement)
  alive(): bool { return this.maxHp - this.damage > 0; }
}

let ents: E[] = [];
let trace: string[] = [];
let rngState: u32 = 0;
function rnd(): f64 { rngState = rngState + 0x6d2b79f5; let t = rngState; t = (t ^ (t >>> 15)) * (t | 1); t = t ^ (t + ((t ^ (t >>> 7)) * (t | 61))); return <f64>((t ^ (t >>> 14)) >>> 0) / 4294967296.0; }

function ent(id: i32): E | null { for (let i = 0; i < ents.length; i++) if (ents[i].id == id) return ents[i]; return null; }
function move(id: i32, to: string): void { const e = ent(id); if (e != null) e!.area = to; }

// ---- named behaviours (the "closure registry") ----
// 1 = deal 1 damage to entity id X (stored as behaviour param via a global target map for brevity)
// here each trigger entry encodes <behaviourId*100 + targetId>
function runBehaviour(beh: i32, self: E, depth: i32): void {
  const kind = beh / 10000; const target = beh % 10000;
  if (kind == 1) resolveDamage(target, 1, depth + 1); // "deal 1 to target"
}

// ---- the pipeline ----
function resolveDamage(targetId: i32, amountIn: i32, depth: i32): void {
  if (depth > MAX_DEPTH) return;
  const t = ent(targetId); if (t == null) return;
  let amount = amountIn;
  // REPLACEMENT (before raw): halving shield
  if (t!.replaceHalve) { const r = <i32>Math.ceil(<f64>amount / 2.0); amount = r; }
  if (amount <= 0) { trace.push('damage:' + targetId.toString() + ':0'); return; }
  // RAW mutation
  t!.damage += amount;
  trace.push('damage:' + targetId.toString() + ':' + amount.toString());
  // TRIGGERS (depth-first): only the DAMAGED entity's own triggers fire (when: ev.target===self), id order
  const owner = ent(targetId);
  if (owner != null && owner!.alive() && owner!.area == 'board') {
    for (let k = 0; k < owner!.triggers.length; k++) runBehaviour(owner!.triggers[k], owner!, depth);
  }
  // SBA: kill any board entity at hp<=0, fire death triggers
  sba(depth);
}
function sba(depth: i32): void {
  let guard = 0;
  while (guard++ < MAX_DEPTH) {
    let victim: E | null = null;
    for (let i = 0; i < ents.length; i++) { const e = ents[i]; if (e.area == 'board' && !e.alive()) { victim = e; break; } }
    if (victim == null) return;
    const v = victim!;
    move(v.id, 'graveyard');
    trace.push('death:' + v.id.toString());
    for (let k = 0; k < v.deathTriggers.length; k++) runBehaviour(v.deathTriggers[k], v, depth + 1);
  }
}

// scenario: "seed|E:id:maxHp:halve:trig:trig|E:...|D:target:amount"  (trig/deathtrig = beh codes, ',' sep)
export function run(seed: i32, scPtr: usize): usize {
  inBump = 65536; retInit(); rngState = seed >>> 0; ents = []; trace = [];
  const parts = readStr(scPtr).split('|');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]; const c = p.charAt(0); const body = p.substring(2);
    if (c == 'E') {
      const f = body.split(':'); const e = new E();
      e.id = I32.parseInt(f[0]); e.maxHp = I32.parseInt(f[1]); e.replaceHalve = f[2] == '1';
      if (f.length > 3 && f[3].length) { const tr = f[3].split(','); for (let z = 0; z < tr.length; z++) e.triggers.push(I32.parseInt(tr[z])); }
      if (f.length > 4 && f[4].length) { const tr = f[4].split(','); for (let z = 0; z < tr.length; z++) e.deathTriggers.push(I32.parseInt(tr[z])); }
      ents.push(e);
    } else if (c == 'D') {
      const f = body.split(':'); resolveDamage(I32.parseInt(f[0]), I32.parseInt(f[1]), 0);
    }
  }
  let out = '{"trace":"' + trace.join(';') + '","ents":[';
  for (let i = 0; i < ents.length; i++) {
    if (i) out += ',';
    out += '{"id":' + ents[i].id.toString() + ',"area":"' + ents[i].area + '","hp":' + (ents[i].maxHp - ents[i].damage).toString() + '}';
  }
  out += ']}';
  return putStr(out);
}
