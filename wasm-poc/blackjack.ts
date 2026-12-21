// W3 — Blackjack core as ONE .wasm module (AssemblyScript). Ports the deterministic round:
//   deck build + shuffle (mulberry32) -> deal -> hit/stand -> dealer to 17 -> payout vs dealer.
// Exports the ABI: create(seed,seats) / intent(gid,seat,msgPtr) / view(gid,seat) / alloc(len).
// The parity harness drives the SAME script through the TS module and this wasm and diffs the result.
//
// Ranks are 1..13 (1=A, 11=J,12=Q,13=K). bjValue matches TS: A=11 or 1, faces=10.

let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump += len; return p; }
class Ret { data: StaticArray<u8> = new StaticArray<u8>(65536); }
const RET = new Ret();
function putStr(s: string): usize {
  const b = String.UTF8.encode(s, false); const len = b.byteLength; const p = changetype<usize>(RET.data);
  store<u32>(p, len); memory.copy(p + 4, changetype<usize>(b), len); return p;
}
function readStr(ptr: usize): string { const len = load<u32>(ptr); const b = new Uint8Array(len); memory.copy(changetype<usize>(b.buffer), ptr + 4, len); return String.UTF8.decode(b.buffer); }

// ---- rng (mulberry32, identical to engine) ----
let rngState: u32 = 0;
function nextRng(): f64 { rngState = rngState + 0x6d2b79f5; let t = rngState; t = (t ^ (t >>> 15)) * (t | 1); t = t ^ (t + ((t ^ (t >>> 7)) * (t | 61))); return <f64>((t ^ (t >>> 14)) >>> 0) / 4294967296.0; }
function randInt(n: i32): i32 { return <i32>Math.floor(nextRng() * <f64>n); }

// ---- blackjack value ----
function bjValue(ranks: i32[]): i32 {
  let total = 0, aces = 0;
  for (let i = 0; i < ranks.length; i++) { const r = ranks[i]; if (r == 1) { aces++; total += 11; } else if (r >= 10) total += 10; else total += r; }
  while (total > 21 && aces > 0) { total -= 10; aces--; }
  return total;
}

const SUITS: string[] = ['♠','♥','♣','♦'];
class Hand { cards: i32[] = []; bet: i32 = 10; done: bool = false; doubled: bool = false; }
class G { deck: i32[] = []; hands: Hand[] = []; dealer: i32[] = []; seat: i32 = 0; active: i32 = 0; phase: i32 = 0; chips: i32[] = []; winner: i32 = -2; }
let G_ = new G();

function deal(): i32 { return G_.deck.pop(); }

export function createWithDeck(deckCsvPtr: usize, seats: i32): i32 {
  inBump = 65536;
  G_ = new G();
  const parts = readStr(deckCsvPtr).split(',');
  const deck: i32[] = [];
  for (let i = 0; i < parts.length; i++) { if (parts[i].length) deck.push(I32.parseInt(parts[i])); }
  G_.deck = deck; // deal() pops from the end (top)
  for (let s = 0; s < seats; s++) { const h = new Hand(); G_.hands.push(h); G_.chips.push(100); }
  for (let round = 0; round < 2; round++) { for (let s = 0; s < seats; s++) G_.hands[s].cards.push(deal()); G_.dealer.push(deal()); }
  G_.phase = 0; G_.active = 0;
  return 1;
}

export function create(seed: i32, seats: i32): i32 {
  inBump = 65536;
  rngState = seed >>> 0;
  G_ = new G();
  // build 4-copy deck of ranks 1..13, then shuffle with the engine algorithm
  const deck: i32[] = [];
  for (let c = 0; c < 4; c++) for (let r = 1; r <= 13; r++) deck.push(r);
  for (let i = deck.length - 1; i > 0; i--) { const j = randInt(i + 1); const t = deck[i]; deck[i] = deck[j]; deck[j] = t; }
  G_.deck = deck;
  for (let s = 0; s < seats; s++) { const h = new Hand(); G_.hands.push(h); G_.chips.push(100); }
  // deal 2 each, dealer 2
  for (let round = 0; round < 2; round++) { for (let s = 0; s < seats; s++) G_.hands[s].cards.push(deal()); G_.dealer.push(deal()); }
  G_.phase = 0; G_.active = 0;
  return 1;
}

// intent msg: "hit" | "stand" | "double"
export function intent(gid: i32, seat: i32, msgPtr: usize): i32 {
  inBump = 65536; // reset input arena (host writes the next message at 65536)
  let op = readStr(msgPtr);
  // accept a bare op ("stand") OR a JSON intent ({"type":"stand",...})
  const ti = op.indexOf('"type"');
  if (ti >= 0) { const q1 = op.indexOf('"', op.indexOf(':', ti)); const q2 = op.indexOf('"', q1 + 1); op = op.substring(q1 + 1, q2); }
  if (G_.phase != 0) return 2;
  if (G_.active >= G_.hands.length || G_.active != seat) return 1;
  const h = G_.hands[G_.active];
  if (op == 'hit') { h.cards.push(deal()); if (bjValue(h.cards) >= 21) h.done = true; }
  else if (op == 'stand') { h.done = true; }
  else if (op == 'double') { if (h.cards.length != 2 || G_.chips[seat] < h.bet) return 1; G_.chips[seat] -= h.bet; h.bet *= 2; h.doubled = true; h.cards.push(deal()); h.done = true; }
  else return 3;
  advance();
  return 0;
}

function advance(): void {
  for (let i = 0; i < G_.hands.length; i++) { if (!G_.hands[i].done && bjValue(G_.hands[i].cards) >= 21) G_.hands[i].done = true; }
  let idx = -1; for (let i = 0; i < G_.hands.length; i++) { if (!G_.hands[i].done) { idx = i; break; } }
  if (idx >= 0) { G_.active = idx; return; }
  resolve();
}
function resolve(): void {
  G_.phase = 1;
  while (bjValue(G_.dealer) < 17 && G_.deck.length > 0) G_.dealer.push(deal());
  const dv = bjValue(G_.dealer);
  const dBlackjack = G_.dealer.length == 2 && dv == 21;
  let best = -2; let bestSeat = -2;
  for (let i = 0; i < G_.hands.length; i++) {
    const h = G_.hands[i]; const v = bjValue(h.cards);
    const pj = h.cards.length == 2 && v == 21;
    let payout = 0;
    if (v > 21) payout = 0;
    else if (pj && !dBlackjack) payout = h.bet * 5 / 2 | 0;
    else if (dBlackjack) payout = 0;
    else if (dv > 21 || v > dv) payout = h.bet * 2;
    else if (v == dv) payout = h.bet;
    else payout = 0;
    G_.chips[i] += payout;
    const delta = payout - h.bet; if (delta > best) { best = delta; bestSeat = i; }
  }
  G_.winner = bestSeat;
  G_.phase = 2;
}

// generic GameView (what the shared UI renders) — same shape as TS GameModule.view()
function rankLabel(r: i32): string { if (r == 1) return 'A'; if (r == 11) return 'J'; if (r == 12) return 'Q'; if (r == 13) return 'K'; return r.toString(); }
export function gview(gid: i32, seat: i32): usize {
  const b = G_;
  let out = '{"game":"blackjack","title":"21点","you":' + seat.toString() + ',"seats":[';
  for (let i = 0; i < b.hands.length; i++) {
    if (i) out += ',';
    const h = b.hands[i];
    const st = '"chips ' + b.chips[i].toString() + '","点数 ' + bjValue(h.cards).toString() + '"';
    out += '{"seat":' + i.toString() + ',"name":"P' + (i + 1).toString() + '","alive":true,"status":[' + st + '],"handCount":' + h.cards.length.toString() + ',"hand":[';
    if (i == seat) { for (let k = 0; k < h.cards.length; k++) { if (k) out += ','; const r = h.cards[k]; const su = SUITS[(i * 7 + k * 3) % 4]; out += '{"uid":' + k.toString() + ',"name":"' + rankLabel(r) + '","rank":"' + rankLabel(r) + '","suit":"' + su + '"}'; } }
    out += ']}';
  }
  out += '],"table":[';
  const reveal = b.phase >= 1;
  for (let k = 0; k < b.dealer.length; k++) {
    if (k) out += ',';
    if (k == 1 && !reveal) out += '{"uid":' + (100 + k).toString() + ',"name":"?","faceDown":true}';
    else out += '{"uid":' + (100 + k).toString() + ',"name":"' + rankLabel(b.dealer[k]) + '","rank":"' + rankLabel(b.dealer[k]) + '","suit":"' + SUITS[(k * 5 + 1) % 4] + '"}';
  }
  out += '],"chips":["phase ' + b.phase.toString() + '","dealer ' + bjValue(b.dealer).toString() + '"],';
  out += '"turn":{"actor":' + (b.phase == 0 ? b.active.toString() : 'null') + ',"step":"' + (b.phase == 0 ? "play" : b.phase == 1 ? "dealer" : "done") + '","round":1},';
  if (b.phase == 0) out += '"prompt":{"yours":true,"text":"hit/stand/double","actions":[{"type":"hit","label":"hit"},{"type":"stand","label":"stand"},{"type":"double","label":"double"}]},';
  else out += '"prompt":null,';
  out += '"over":' + (b.phase == 2 ? '{"winner":' + b.winner.toString() + ',"text":"done"}' : 'null') + '}';
  return putStr(out);
}

export function view(gid: i32, seat: i32): usize {
  let out = '{"phase":' + G_.phase.toString() + ',"winner":' + G_.winner.toString() + ',"chips":[' + G_.chips.join(',') + '],"hands":[';
  for (let i = 0; i < G_.hands.length; i++) { if (i) out += ','; const h = G_.hands[i]; out += '{"v":' + bjValue(h.cards).toString() + ',"cards":' + h.cards.length.toString() + ',"bet":' + h.bet.toString() + '}'; }
  out += '],"dealer":' + bjValue(G_.dealer).toString() + '}';
  return putStr(out);
}
