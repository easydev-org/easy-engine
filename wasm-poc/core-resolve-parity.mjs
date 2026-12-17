// W2 parity: run the SAME scenario through the TS engine (real resolution pipeline) and the AS .wasm
// (ported pipeline). Diff trace + final entity state. This proves the ordering (replacement → raw →
// triggers depth-first → SBA) is identical.
import { readFileSync } from 'node:fs';
import { createGame } from '/disks/easy-engine/engine-ts/dist/cardengine/index.js';
import { resolveEffect } from '/disks/easy-engine/engine-ts/dist/cardengine/index.js';

const wasmPath = process.argv[2] || '/disks/easy-engine/wasm-poc/core-resolve.wasm';
const bytes = readFileSync(wasmPath);
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function runWasm(seed, sc) {
  const mem = ex.memory;
  const b = new TextEncoder().encode(sc);
  const p = ex.alloc(4 + b.length);
  new DataView(mem.buffer).setUint32(p, b.length, true);
  new Uint8Array(mem.buffer, p + 4, b.length).set(b);
  const rp = ex.run(seed, p);
  const len = new DataView(mem.buffer).getUint32(rp, true);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len)));
}

// TS oracle: build a small game, spawn entities with the same behaviours as the AS scenario, apply damage,
// capture the same trace format ('damage:id:amt' and 'death:id').
let seq = 900000;
function runTS(sc) {
  const g = createGame({ seed: 1 });
  const trace = [];
  const byId = new Map();
  // parse scenario
  for (const part of sc.split('|')) {
    const c = part[0], body = part.slice(2);
    if (c === 'E') {
      const f = body.split(':');
      const id = Number(f[0]), maxHp = Number(f[1]), halve = f[2] === '1';
      const trigs = (f[3] || '').split(',').filter(Boolean).map(Number);
      const deathTrigs = (f[4] || '').split(',').filter(Boolean).map(Number);
      const e = { id, name: 'X', owner: 0, area: 'board', stats: { maxHp, atk: 0 }, tags: new Set(), data: {}, damage: 0 };
      // replacement: halve
      if (halve) e.replacements = [{ on: 'damage', when: (_s, ev) => ev.target === id, replace: (_s, ev) => Math.ceil(ev.amount / 2) }];
      // damage triggers: behaviour code beh = kind*100+target; kind 1 => deal 1 to target
      e.triggers = trigs.filter((b) => Math.floor(b / 10000) === 1).map((b) => ({ on: 'damage', when: (_s, ev) => ev.target === id, run: () => [{ kind: 'damage', target: { kind: 'entity', id: b % 10000 }, amount: 1 }] }));
      // death triggers
      (e).triggers = [...(e.triggers || []), ...deathTrigs.filter((b) => Math.floor(b / 10000) === 1).map((b) => ({ on: 'death', when: (_s, ev) => ev.target === id, run: () => [{ kind: 'damage', target: { kind: 'entity', id: b % 10000 }, amount: 1 }] }))];
      g.entities.set(id, e); byId.set(id, e);
    }
  }
  // apply damage ops, capturing trace from the returned events
  for (const part of sc.split('|')) {
    const c = part[0], body = part.slice(2);
    if (c === 'D') {
      const [tgt, amt] = body.split(':').map(Number);
      const evs = resolveEffect(g, { kind: 'damage', target: { kind: 'entity', id: tgt }, amount: amt });
      for (const ev of evs) {
        if (ev.type === 'damage') trace.push(`damage:${ev.target}:${ev.amount}`);
        else if (ev.type === 'death') trace.push(`death:${ev.target}`);
      }
    }
  }
  const ents = [...byId.values()].map((e) => ({ id: e.id, area: e.area, hp: (e.stats.maxHp ?? 0) - (e.damage ?? 0) }));
  return { trace: trace.join(';'), ents };
}

let pass = 0, fail = 0;
const scenarios = [
  // plain damage
  `seed|E:1:5:0::|D:1:2`,
  // lethal -> death
  `seed|E:1:2:0::|D:1:5`,
  // halving shield: 5 -> ceil(2.5)=3 damage -> hp 5-3=2
  `seed|E:1:5:1::|D:1:5`,
  // damage trigger chain: entity1 takes dmg -> deals 1 to entity2 (kills hp1)
  `seed|E:1001:10:0:11002:|E:1002:1:0::|D:1001:2`,
];
for (const sc of scenarios) {
  const a = runWasm(1, sc);
  const t = runTS(sc);
  const okTrace = a.trace === t.trace;
  const okEnt = JSON.stringify(a.ents.slice().sort((x, y) => x.id - y.id)) === JSON.stringify(t.ents.slice().sort((x, y) => x.id - y.id));
  console.log(`${okTrace && okEnt ? 'ok ' : 'X  '} ${sc}\n   as.trace=${a.trace} | ts.trace=${t.trace}\n   as.ents=${JSON.stringify(a.ents)} | ts.ents=${JSON.stringify(t.ents)}`);
  if (okTrace && okEnt) pass++; else fail++;
}
console.log(fail === 0 ? `W2 PASS (${pass}/${pass + fail})` : `W2 FAIL (${fail})`);
process.exit(fail === 0 ? 0 : 1);
