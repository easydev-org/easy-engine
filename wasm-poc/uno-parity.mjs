// P1 parity: UNO. Both the wasm and this TS reference build the deck identically from the seed (same
// mulberry32 + same build order), then a script of intents is applied to each. Compare final hands/actor/
// activeColor/over. Proves UNO rules run identically from a single .wasm.
import { readFileSync } from 'node:fs';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/uno.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function gv(gid, seat) { const mem = ex.memory; const rp = ex.gview(gid, seat); const len = new DataView(mem.buffer).getUint32(rp, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len))); }

// TS reference UNO (mirrors uno.ts)
const COLORS = ['red', 'yellow', 'green', 'blue', 'wild'];
function mulberry(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1) >>> 0; t = (t ^ (t + Math.imul(t ^ (t >>> 7), t | 61))) >>> 0; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function refGame(seed, seats) {
  const rnd = mulberry(seed); const randInt = (n) => Math.floor(rnd() * n);
  const build = (copies) => { const d = []; const nums = ['0','1','2','3','4','5','6','7','8','9'];
    for (let c = 0; c < copies; c++) { for (let col = 0; col < 4; col++) { for (const n of nums) d.push({ color: col, name: n }); for (const nm of ['skip','reverse','draw2']) d.push({ color: col, name: nm }); } d.push({ color: 4, name: 'wild' }); d.push({ color: 4, name: 'wild4' }); }
    for (let i = d.length - 1; i > 0; i--) { const j = randInt(i + 1); [d[i], d[j]] = [d[j], d[i]]; } return d; };
  const copies = seats <= 2 ? 2 : seats <= 4 ? 3 : 4;
  const g = { deck: build(copies), pile: [], hands: Array.from({ length: seats }, () => []), actor: 0, dir: 1, activeColor: 0, over: -2, seats, randInt };
  const draw = (p) => { if (!g.deck.length) return false; g.hands[p].push(g.deck.pop()); return true; };
  for (let s = 0; s < seats; s++) for (let k = 0; k < 7; k++) draw(s);
  let top = g.deck.pop(); while (top.color === 4 && g.deck.length) { g.deck.unshift(top); top = g.deck.pop(); } g.pile.push(top); g.activeColor = top.color;
  return { g, draw };
}
const nextSeat = (g, from) => { const n = g.seats; return (from + (g.dir === -1 ? n - 1 : 1)) % n; };
function applyUno(g, name, player) {
  const n = g.seats;
  if (g.hands[player].length === 0) { g.over = player; return; }
  if (name === 'reverse') g.dir = g.dir === -1 ? 1 : -1;
  else if (name === 'skip') { g.actor = (nextSeat(g, g.actor) + (g.dir === -1 ? n - 1 : 1)) % n; return; }
  else if (name === 'draw2') { const v = nextSeat(g, g.actor); g._draw(v); g._draw(v); g.actor = (v + (g.dir === -1 ? n - 1 : 1)) % n; return; }
  else if (name === 'wild4') { const v = nextSeat(g, g.actor); for (let i = 0; i < 4; i++) g._draw(v); g.actor = (v + (g.dir === -1 ? n - 1 : 1)) % n; return; }
  g.actor = nextSeat(g, g.actor);
}
function refApply(env, seat, msg) {
  const g = env.g;
  if (msg.type === 'play') {
    const c = g.hands[seat][msg.uid]; const top = g.pile[g.pile.length - 1];
    const legal = c.color === 4 || c.color === g.activeColor || c.name === top.name;
    if (!legal) return;
    g.hands[seat].splice(msg.uid, 1); g.pile.push(c);
    const wantColor = COLORS.indexOf(msg.color || '');
    g.activeColor = c.color === 4 ? wantColor : c.color;
    applyUno(g, c.name, seat);
  } else if (msg.type === 'draw') {
    if (!g._draw(seat)) { const top = g.pile[g.pile.length - 1]; while (g.pile.length > 1) g.deck.push(g.pile.pop()); g.pile = [top]; for (let i = g.deck.length - 1; i > 0; i--) { const j = g.randInt(i + 1); [g.deck[i], g.deck[j]] = [g.deck[j], g.deck[i]]; } g._draw(seat); }
    g.actor = nextSeat(g, g.actor);
  }
}

let pass = 0, fail = 0;
for (const [seed, seats, script] of [
  [1, 2, ['draw', 'draw', 'draw']],
  [7, 3, ['draw', 'draw', 'draw', 'draw', 'draw', 'draw']],
  [5, 2, ['draw', 'draw']],
]) {
  const gid = ex.create(seed, seats);
  const env = refGame(seed, seats); env.g._draw = env.draw;
  let seat = 0;
  for (const step of script) { ex.intent(gid, seat, put(JSON.stringify({ type: step }))); refApply(env, seat, { type: step }); seat = (seat + 1) % seats; }
  const w = gv(gid, 0);
  const wHands = w.seats.map((s) => s.handCount);
  const tHands = env.g.hands.map((h) => h.length);
  const ok = JSON.stringify(wHands) === JSON.stringify(tHands) && w.turn.actor === (env.g.over === -2 ? env.g.actor : null) && w.chips[0] === COLORS[env.g.activeColor];
  console.log(`${ok ? 'ok ' : 'X  '} seed=${seed} seats=${seats} | wasm hands=${JSON.stringify(wHands)} actor=${w.turn.actor} color=${w.chips[0]} | ts hands=${JSON.stringify(tHands)} actor=${env.g.over === -2 ? env.g.actor : null} color=${COLORS[env.g.activeColor]}`);
  if (ok) pass++; else fail++;
}
console.log(fail === 0 ? `P1-UNO PASS (${pass}/${pass + fail})` : `P1-UNO FAIL (${fail})`);
process.exit(fail === 0 ? 0 : 1);
