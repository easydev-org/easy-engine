// P1 — UNO as one .wasm (AssemblyScript). Ports the round: 4-color × ranks + wilds, deal 7, legal-play
// (color/name/wild), draw-and-pass (reshuffle pile when empty), skip/reverse/draw2/wild4, direction, win.
// ABI: create(seed,seats) / intent(gid,seat,msgPtr[{"type":"play","uid":N,"color":"blue"}|{"type":"draw"}]) / gview(gid,seat).
// Card: color index 0..3 (red,yellow,green,blue) or 4=wild; rank name index into RANKS.

let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump += len; return p; }
class Ret { data: StaticArray<u8> = new StaticArray<u8>(131072); }
const RET = new Ret();
function putStr(s: string): usize { const b = String.UTF8.encode(s, false); const len = b.byteLength; const p = changetype<usize>(RET.data); store<u32>(p, len); memory.copy(p + 4, changetype<usize>(b), len); return p; }
function readStr(ptr: usize): string { const len = load<u32>(ptr); const b = new Uint8Array(len); memory.copy(changetype<usize>(b.buffer), ptr + 4, len); return String.UTF8.decode(b.buffer); }

let rngState: u32 = 0;
function nextRng(): f64 { rngState = rngState + 0x6d2b79f5; let t = rngState; t = (t ^ (t >>> 15)) * (t | 1); t = t ^ (t + ((t ^ (t >>> 7)) * (t | 61))); return <f64>((t ^ (t >>> 14)) >>> 0) / 4294967296.0; }
function randInt(n: i32): i32 { return <i32>Math.floor(nextRng() * <f64>n); }

const COLORS: string[] = ['red', 'yellow', 'green', 'blue', 'wild'];
class Card { color: i32 = 0; name: string = ''; }
class G {
  deck: Card[] = []; pile: Card[] = []; hands: Card[][] = []; colors: i32[][] = [];
  actor: i32 = 0; dir: i32 = 1; activeColor: i32 = 0; over: i32 = -2; // -2 none, -1 draw, else seat
}
let G_ = new G();

function buildDeck(copies: i32): Card[] {
  const d: Card[] = [];
  const numbers = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
  for (let c = 0; c < copies; c++) {
    for (let col = 0; col < 4; col++) { for (let n = 0; n < 10; n++) { const k = new Card(); k.color = col; k.name = numbers[n]; d.push(k); } const extras = ['skip','reverse','draw2']; for (let ei = 0; ei < extras.length; ei++) { const k = new Card(); k.color = col; k.name = extras[ei]; d.push(k); } }
    { const k = new Card(); k.color = 4; k.name = 'wild'; d.push(k); }
    { const k = new Card(); k.color = 4; k.name = 'wild4'; d.push(k); }
  }
  for (let i = d.length - 1; i > 0; i--) { const j = randInt(i + 1); const t = d[i]; d[i] = d[j]; d[j] = t; }
  return d;
}
function draw(p: i32): bool {
  if (G_.deck.length == 0) return false;
  const c = G_.deck.pop(); G_.hands[p].push(c); return true;
}
function nextSeat(from: i32): i32 { const n = G_.hands.length; return (from + (G_.dir == -1 ? n - 1 : 1)) % n; }

export function create(seed: i32, seats: i32): i32 {
  inBump = 65536; rngState = seed >>> 0; G_ = new G();
  const copies = seats <= 2 ? 2 : seats <= 4 ? 3 : 4;
  G_.deck = buildDeck(copies);
  for (let s = 0; s < seats; s++) G_.hands.push([]);
  for (let s = 0; s < seats; s++) for (let k = 0; k < 7; k++) draw(s);
  // flip first non-wild as the pile top
  let top = G_.deck.pop(); while (top.color == 4 && G_.deck.length > 0) { G_.deck.unshift(top); top = G_.deck.pop(); }
  G_.pile.push(top); G_.activeColor = top.color;
  G_.actor = 0; G_.dir = 1; G_.over = -2;
  return 1;
}

function legal(c: Card): bool {
  if (c.color == 4) return true;
  const top = G_.pile[G_.pile.length - 1];
  return c.color == G_.activeColor || c.name == top.name;
}

function applyUno(name: string, player: i32): void {
  const n = G_.hands.length;
  if (G_.hands[player].length == 0) { G_.over = player; return; }
  if (name == 'reverse') G_.dir = (G_.dir == -1 ? 1 : -1);
  else if (name == 'skip') { G_.actor = (nextSeat(G_.actor) + (G_.dir == -1 ? n - 1 : 1)) % n; return; }
  else if (name == 'draw2') { const v = nextSeat(G_.actor); draw(v); draw(v); G_.actor = (v + (G_.dir == -1 ? n - 1 : 1)) % n; return; }
  else if (name == 'wild4') { const v = nextSeat(G_.actor); for (let i = 0; i < 4; i++) draw(v); G_.actor = (v + (G_.dir == -1 ? n - 1 : 1)) % n; return; }
  G_.actor = nextSeat(G_.actor);
}

export function intent(gid: i32, seat: i32, msgPtr: usize): i32 {
  inBump = 65536; // reset input arena (host writes the next message at 65536)
  if (G_.over != -2) return 9;
  if (G_.actor != seat) return 1;
  const raw = readStr(msgPtr);
  let type = ''; let uid = -1; let color = '';
  // tiny field extraction from {"type":"...","uid":N,"color":"..."}
  { const t = raw.indexOf('"type"'); if (t >= 0) { const q1 = raw.indexOf('"', raw.indexOf(':', t)); const q2 = raw.indexOf('"', q1 + 1); type = raw.substring(q1 + 1, q2); } }
  { const u = raw.indexOf('"uid"'); if (u >= 0) { const c = raw.indexOf(':', u); let e = c + 1; while (e < raw.length && (raw.charCodeAt(e) == 32)) e++; let n = ''; while (e < raw.length) { const ch = raw.charCodeAt(e); if (ch >= 48 && ch <= 57) { n += raw.charAt(e); e++; } else break; } if (n.length) uid = I32.parseInt(n); } }
  { const cI = raw.indexOf('"color"'); if (cI >= 0) { const q1 = raw.indexOf('"', raw.indexOf(':', cI)); const q2 = raw.indexOf('"', q1 + 1); color = raw.substring(q1 + 1, q2); } }
  if (type == 'play') {
    if (uid < 0 || uid >= G_.hands[seat].length) return 2;
    const c = G_.hands[seat][uid];
    if (!legal(c)) return 3;
    let wantColor = -1; for (let i = 0; i < 4; i++) if (COLORS[i] == color) wantColor = i;
    if (c.color == 4 && wantColor < 0) return 4;
    G_.hands[seat].splice(uid, 1);
    G_.pile.push(c);
    G_.activeColor = c.color == 4 ? wantColor : c.color;
    applyUno(c.name, seat);
    return 0;
  }
  if (type == 'draw') {
    if (!draw(seat)) { // reshuffle pile (keep top)
      const top = G_.pile[G_.pile.length - 1];
      while (G_.pile.length > 1) G_.deck.push(G_.pile.pop());
      G_.pile = [top];
      for (let i = G_.deck.length - 1; i > 0; i--) { const j = randInt(i + 1); const t = G_.deck[i]; G_.deck[i] = G_.deck[j]; G_.deck[j] = t; }
      draw(seat);
    }
    G_.actor = nextSeat(G_.actor);
    return 0;
  }
  return 5;
}

export function gview(gid: i32, seat: i32): usize {
  let out = '{"game":"uno","title":"UNO","you":' + seat.toString() + ',"seats":[';
  for (let s = 0; s < G_.hands.length; s++) {
    if (s) out += ',';
    out += '{"seat":' + s.toString() + ',"name":"P' + (s + 1).toString() + '","alive":true,"status":['; out += G_.hands[s].length == 1 ? '"UNO!"' : ''; out += '],"handCount":' + G_.hands[s].length.toString() + ',"hand":[';
    if (s == seat) { for (let i = 0; i < G_.hands[s].length; i++) { const c = G_.hands[s][i]; if (i) out += ','; out += '{"uid":' + i.toString() + ',"name":"' + c.name + '","kind":"card","suit":"' + COLORS[c.color] + '","rank":"' + c.name + '"}'; } }
    out += ']}';
  }
  const top = G_.pile[G_.pile.length - 1];
  out += '],"table":[{"uid":-1,"name":"' + top.name + '","kind":"card","suit":"' + COLORS[top.color] + '","rank":"' + top.name + '","note":"' + COLORS[top.color] + '"}],"chips":["' + COLORS[G_.activeColor] + '"],"turn":{"actor":' + (G_.over == -2 ? G_.actor.toString() : 'null') + ',"step":"play","round":1},"prompt":';
  if (G_.over == -2 && seat >= 0 && G_.actor == seat) {
    out += '{"yours":true,"text":"选一张能出的牌，或摸牌","actions":[{"type":"play","label":"出牌","select":{"from":"hand","min":1,"max":1},"choices":[';
    let first = true;
    for (let i = 0; i < G_.hands[seat].length; i++) { if (!legal(G_.hands[seat][i])) continue; if (!first) out += ','; first = false; out += i.toString(); }
    out += ']}';
    // wild cards: the colour choice is a step of the action (appears once a wild is selected), not a
    // secret default on the discard pile.
    for (let i = 0; i < G_.hands[seat].length; i++) {
      const c = G_.hands[seat][i];
      if (c.color != 4) continue;
      for (let col = 0; col < 4; col++) out += ',{"type":"play","label":"' + COLORS[col] + '","select":{"from":"hand","min":1,"max":1},"choices":[' + i.toString() + '],"payload":{"color":"' + COLORS[col] + '"}}';
    }
    out += ',{"type":"draw","label":"摸牌"}]}';
  } else out += 'null';
  out += ',"over":';
  out += G_.over == -2 ? 'null' : '{"winner":' + (G_.over == -1 ? '-1' : G_.over.toString()) + ',"text":"done"}';
  out += '}';
  return putStr(out);
}
