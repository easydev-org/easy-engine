import { readFileSync } from 'node:fs';
const bytes = readFileSync(process.argv[2] || '/disks/easy-engine/wasm-poc/blackjack.wasm');
const { instance } = await WebAssembly.instantiate(bytes, { env: { abort: () => { throw new Error('abort'); } } });
const ex = instance.exports;
function put(s) { const mem = ex.memory; const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; }
function wCreateDeck(deck, seats) { return ex.createWithDeck(put(deck.join(',')), seats); }
function wIntent(gid, seat, s) { return ex.intent(gid, seat, put(s)); }
function wView(gid) { const mem = ex.memory; const rp = ex.view(gid, 0); const len = new DataView(mem.buffer).getUint32(rp, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len))); }

// TS reference: same rules over the SAME deck (top = end). Mirrors the engine's bjValue/dealerTo17/payout.
function bj(ranks) { let t = 0, a = 0; for (const r of ranks) { if (r === 1) { a++; t += 11; } else if (r >= 10) t += 10; else t += r; } while (t > 21 && a > 0) { t -= 10; a--; } return t; }
function tsRound(deck, seats, script) {
  const d = [...deck];
  const deal = () => d.pop();
  const hands = Array.from({ length: seats }, () => ({ cards: [], bet: 10, done: false, doubled: false }));
  const chips = new Array(seats).fill(100);
  const dealer = [];
  // mirror the real module: deal 2 to each seat first, THEN 2 to the dealer
  for (let round = 0; round < 2; round++) { for (const h of hands) h.cards.push(deal()); dealer.push(deal()); }
  let active = 0; const mark = () => { for (const h of hands) if (!h.done && bj(h.cards) >= 21) h.done = true; };
  for (const step of script) {
    mark(); active = hands.findIndex((h) => !h.done); if (active < 0) break;
    const h = hands[active];
    if (step === 'hit') h.cards.push(deal());
    else if (step === 'stand') h.done = true;
    else if (step === 'double') { h.bet *= 2; chips[active] -= 10; h.doubled = true; h.cards.push(deal()); h.done = true; }
  }
  mark(); if (!hands.some((h) => !h.done)) {
    while (bj(dealer) < 17 && d.length) dealer.push(deal());
    const dv = bj(dealer), dBJ = dealer.length === 2 && dv === 21;
    hands.forEach((h, i) => { const v = bj(h.cards), pj = h.cards.length === 2 && v === 21; let pay = 0;
      if (v > 21) pay = 0; else if (pj && !dBJ) pay = Math.floor(h.bet * 2.5); else if (dBJ) pay = 0; else if (dv > 21 || v > dv) pay = h.bet * 2; else if (v === dv) pay = h.bet; else pay = 0;
      chips[i] += pay; });
  }
  return { chips, dealer: bj(dealer) };
}

const decks = [
  [[1,13],[1]], // dealer/players get fixed hands
];
// fixed decks (top = last element; deal pops from end). Choose deterministic decks:
const cases = [
  { deck: [5, 9, 10, 6, 2, 10, 7, 8, 3, 4, 1, 6, 5, 9], seats: 1, script: ['stand'] },       // player vs dealer
  { deck: [5, 9, 10, 6, 2, 10, 7, 8, 3, 4, 1, 6, 5, 9], seats: 1, script: ['hit', 'stand'] },
  { deck: [10, 8, 5, 6, 2, 9, 10, 3, 7, 4, 1, 6, 5, 9], seats: 2, script: ['stand', 'stand'] },
  { deck: [4, 7, 9, 10, 6, 2, 5, 8, 3, 1, 10, 6, 5, 9], seats: 1, script: ['double'] },
];
let pass = 0, fail = 0;
for (const c of cases) {
  const gid = wCreateDeck(c.deck, c.seats);
  // seat 0 acts first; after it stands/hits-to-done, seat 1 acts, etc. Send each step to the current seat.
  let seatPtr = 0;
  for (const step of c.script) { wIntent(gid, seatPtr, step); seatPtr = (seatPtr + 1) % c.seats; }
  const w = wView(gid);
  const t = tsRound(c.deck, c.seats, c.script);
  const ok = JSON.stringify(w.chips) === JSON.stringify(t.chips) && w.dealer === t.dealer;
  console.log(`${ok ? 'ok ' : 'X  '} seats=${c.seats} ${c.script.join(',')} | wasm chips=${JSON.stringify(w.chips)} dealer=${w.dealer} | ts chips=${JSON.stringify(t.chips)} dealer=${t.dealer}`);
  if (ok) pass++; else fail++;
}
console.log(fail === 0 ? `W3 PASS (${pass}/${pass + fail})` : `W3 FAIL (${fail})`);
process.exit(fail === 0 ? 0 : 1);
