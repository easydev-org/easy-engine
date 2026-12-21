// P1 — 狼人杀 Werewolf (6p) FULL ROUND as one .wasm. Mirrors the TS module exactly: role shuffle
// (狼,狼,村民,预言家,女巫,猎人) via mulberry32, night wolves→seer→witch, day plurality vote, hunter shot,
// win checks (village wins when no wolves; wolves win at parity), and the TS quirk that night-kill + poison
// are resolved AFTER the lynch tally (each vote phase is a full day+night cycle).
// ABI: create(seed,seats=6) / intent(gid,seat,msg) / gview(gid,seat).
let inBump: usize = 0;
export function alloc(len: i32): usize { const p = inBump; inBump += len; return p; }
class Ret { data: StaticArray<u8> = new StaticArray<u8>(131072); }
const RET = new Ret();
function putStr(s: string): usize { const b = String.UTF8.encode(s, false); const len = b.byteLength; const p = changetype<usize>(RET.data); store<u32>(p, len); memory.copy(p + 4, changetype<usize>(b), len); return p; }
function readStr(ptr: usize): string { const len = load<u32>(ptr); const b = new Uint8Array(len); memory.copy(changetype<usize>(b.buffer), ptr + 4, len); return String.UTF8.decode(b.buffer); }
let rngState: u32 = 0;
function nextRng(): f64 { rngState = rngState + 0x6d2b79f5; let t = rngState; t = (t ^ (t >>> 15)) * (t | 1); t = t ^ (t + ((t ^ (t >>> 7)) * (t | 61))); return <f64>((t ^ (t >>> 14)) >>> 0) / 4294967296.0; }
function randInt(n: i32): i32 { return <i32>Math.floor(nextRng() * <f64>n); }

const ROLES: string[] = ['狼人','狼人','村民','预言家','女巫','猎人'];
class G {
  n: i32 = 6;
  role: i32[] = [];       // 0 wolf,1 villager,2 seer,3 witch,4 hunter
  alive: bool[] = [];
  phase: i32 = 0;         // 0 wolves,1 seer,2 witch,3 day-vote
  nightKill: i32 = -1; poison: i32 = -1;
  healPotion: i32 = 1; poisonPotion: i32 = 1;
  pendingHunter: i32 = -1;
  lastCheck: i32 = -1; lastCheckWolf: i32 = 0;
  votes: i32[] = [];      // per seat: target or -1
  over: i32 = -2;         // -2 none, -1 draw(village), else wolf seat
  winText: i32 = 0;       // 1 village, 2 wolves
}
let G_ = new G();

function isWolf(r: i32): bool { return r == 0 || r == 1; } // ROLES = [狼人,狼人,村民,预言家,女巫,猎人]
function roleName(r: i32): string { return ROLES[r]; }
function wolvesCount(): i32 { let c = 0; for (let i = 0; i < G_.n; i++) if (G_.alive[i] && isWolf(G_.role[i])) c++; return c; }
function villagerCount(): i32 { let c = 0; for (let i = 0; i < G_.n; i++) if (G_.alive[i] && !isWolf(G_.role[i])) c++; return c; }
function aliveCount(): i32 { let c = 0; for (let i = 0; i < G_.n; i++) if (G_.alive[i]) c++; return c; }
function firstWolf(): i32 { for (let i = 0; i < G_.n; i++) if (G_.alive[i] && isWolf(G_.role[i])) return i; return -1; }
function kill(p: i32): void { G_.alive[p] = false; }
function resolveDeath(p: i32, canShoot: bool): void {
  if (p < 0 || p >= G_.n || !G_.alive[p]) return;
  kill(p);
  if (G_.role[p] == 5 && canShoot) G_.pendingHunter = p;
}
function checkWin(): void {
  const w = wolvesCount(), v = villagerCount();
  if (w == 0) { G_.over = -1; G_.winText = 1; }
  else if (w >= v) { G_.over = firstWolf(); G_.winText = 2; }
}

export function create(seed: i32, seats: i32): i32 {
  inBump = 65536; rngState = seed >>> 0; G_ = new G(); G_.n = seats;
  // TS roles = ROLES.slice(0,seats) then Fisher-Yates shuffle with mulberry32
  const roles: i32[] = [];
  for (let i = 0; i < seats; i++) roles.push(i); // role index == position for first 6
  // shuffle: note ROLES are ["狼人","狼人","村民","预言家","女巫","猎人"] so index maps directly
  for (let i = roles.length - 1; i > 0; i--) { const j = randInt(i + 1); const t = roles[i]; roles[i] = roles[j]; roles[j] = t; }
  G_.role = roles;
  G_.alive = []; for (let i = 0; i < seats; i++) G_.alive.push(true);
  G_.phase = 0; G_.nightKill = -1; G_.poison = -1; G_.healPotion = 1; G_.poisonPotion = 1; G_.pendingHunter = -1;
  G_.lastCheck = -1; G_.lastCheckWolf = 0; G_.votes = []; for (let i = 0; i < seats; i++) G_.votes.push(-1);
  G_.over = -2; G_.winText = 0;
  return 1;
}

function getStr(raw: string, key: string): string {
  const k = raw.indexOf('"' + key + '"'); if (k < 0) return '';
  const c = raw.indexOf(':', k); if (c < 0) return '';
  const q1 = raw.indexOf('"', c); if (q1 < 0) return '';
  const q2 = raw.indexOf('"', q1 + 1); if (q2 < 0) return '';
  return raw.substring(q1 + 1, q2);
}
function getInt(raw: string, key: string, def: i32): i32 {
  const k = raw.indexOf('"' + key + '"'); if (k < 0) return def;
  const c = raw.indexOf(':', k); if (c < 0) return def;
  let e = c + 1; while (e < raw.length && raw.charCodeAt(e) == 32) e++;
  let n = ''; while (e < raw.length) { const ch = raw.charCodeAt(e); if (ch >= 48 && ch <= 57) { n += raw.charAt(e); e++; } else break; }
  if (!n.length) return def; return I32.parseInt(n);
}

function advancePhase(): void {
  let guard = 0;
  while (G_.over == -2 && guard++ < 8) {
    if (G_.phase == 1) {
      let seerAlive = false; for (let s = 0; s < G_.n; s++) if (G_.alive[s] && G_.role[s] == 3) seerAlive = true;
      if (!seerAlive) { G_.phase = 2; continue; }
      return;
    }
    if (G_.phase == 2) {
      let witchAlive = false; for (let s = 0; s < G_.n; s++) if (G_.alive[s] && G_.role[s] == 4) witchAlive = true;
      if (!witchAlive) { G_.phase = 3; continue; }
      return;
    }
    return;
  }
}

export function intent(gid: i32, seat: i32, msgPtr: usize): i32 {
  inBump = 65536; // reset input arena (host writes the next message at 65536)
  if (G_.over != -2) return 9;
  const raw0 = readStr(msgPtr); const type0 = getStr(raw0, 'type');
  // the hunter may shoot after dying (pendingHunter), so the dead-seat gate must not block that
  if (type0 == 'shoot' && G_.role[seat] == 5 && G_.pendingHunter == seat) {
    const t = getInt(raw0, 'target', -1);
    if (t < 0 || t >= G_.n || !G_.alive[t]) return 2;
    kill(t); G_.pendingHunter = -1; checkWin(); return 0;
  }
  if (!G_.alive[seat]) return 10;
  const raw = raw0; const type = type0;
  const phase = G_.phase;
  if (type == 'kill' && phase == 0 && isWolf(G_.role[seat])) {
    const t = getInt(raw, 'target', -1);
    if (t < 0 || t >= G_.n || !G_.alive[t] || isWolf(G_.role[t])) return 2;
    G_.nightKill = t; G_.phase = 1; advancePhase(); return 0;
  }
  if (type == 'check' && phase == 1 && G_.role[seat] == 3) {
    const t = getInt(raw, 'target', -1);
    G_.lastCheck = t; G_.lastCheckWolf = (t >= 0 && t < G_.n && isWolf(G_.role[t])) ? 1 : 0; G_.phase = 2; advancePhase(); return 0;
  }
  if (phase == 2 && G_.role[seat] == 4) {
    if (type == 'heal') { const k = G_.nightKill; if (G_.healPotion > 0 && k >= 0) { G_.healPotion = 0; G_.nightKill = -1; } G_.phase = 3; return 0; }
    if (type == 'poison') { const t = getInt(raw, 'target', -1); if (G_.poisonPotion > 0 && t >= 0 && t < G_.n && G_.alive[t]) { G_.poisonPotion = 0; G_.poison = t; } G_.phase = 3; return 0; }
    if (type == 'pass') { G_.phase = 3; return 0; }
    return 3;
  }
  if (type == 'shoot' && G_.role[seat] == 5 && G_.pendingHunter == seat) {
    const t = getInt(raw, 'target', -1);
    if (t < 0 || t >= G_.n || !G_.alive[t]) return 2;
    kill(t); G_.pendingHunter = -1; checkWin(); return 0;
  }
  if (type == 'vote' && phase == 3) {
    const t = getInt(raw, 'target', -1);
    if (t < 0 || t >= G_.n || !G_.alive[t]) return 2;
    if (G_.votes[seat] != -1) return 4;
    G_.votes[seat] = t;
    const aliveN = aliveCount();
    let castCount = 0; for (let i = 0; i < G_.n; i++) if (G_.alive[i] && G_.votes[i] != -1) castCount++;
    if (castCount >= aliveN) {
      // tally plurality over alive targets
      const tally: i32[] = []; for (let i = 0; i < G_.n; i++) tally.push(0);
      for (let i = 0; i < G_.n; i++) { const tgt = G_.votes[i]; if (tgt >= 0 && G_.alive[tgt]) tally[tgt]++; }
      let best = -1, bestCount = 0, tie = false;
      for (let k = 0; k < G_.n; k++) { const c = tally[k]; if (c > bestCount) { best = k; bestCount = c; tie = false; } else if (c == bestCount && c > 0) tie = true; }
      if (!tie && bestCount > 0 && best >= 0) resolveDeath(best, false);
      checkWin();
      if (G_.over == -2) {
        const nk = G_.nightKill;
        if (nk >= 0) resolveDeath(nk, false);
        const po = G_.poison;
        if (po >= 0) resolveDeath(po, true);
        checkWin();
        G_.nightKill = -1; G_.poison = -1; G_.phase = 0; advancePhase();
        for (let i = 0; i < G_.n; i++) G_.votes[i] = -1;
      }
    }
    return 0;
  }
  return 5;
}

export function gview(gid: i32, seat: i32): usize {
  const phase = G_.phase;
  const phaseName = phase == 0 ? '夜晚·狼人行动' : phase == 1 ? '夜晚·预言家查验' : phase == 2 ? '夜晚·女巫行动' : '白天·投票';
  const myRole = (seat >= 0 && seat < G_.n) ? roleName(G_.role[seat]) : '';
  let out = '{"game":"werewolf","title":"狼人杀","you":' + seat.toString() + ',"seats":[';
  for (let s = 0; s < G_.n; s++) {
    if (s) out += ',';
    out += '{"seat":' + s.toString() + ',"name":"P' + (s + 1).toString() + '","alive":' + (G_.alive[s] ? 'true' : 'false') + ',"status":[' + (G_.alive[s] ? '' : '"阵亡"') + '],"handCount":0,"hand":[]}';
  }
  out += '],"table":[],"chips":["' + phaseName + '","你的身份 ' + myRole + '"],"turn":{"actor":null,"step":"' + phaseName + '","round":' + (phase <= 1 ? '1' : '2') + '},"prompt":';
  const canAct = G_.over == -2 && seat >= 0 && seat < G_.n && G_.alive[seat] && ((phase == 0 && isWolf(G_.role[seat])) || (phase == 1 && G_.role[seat] == 3) || (phase == 2 && G_.role[seat] == 4) || phase == 3);
  const canShoot = G_.over == -2 && seat >= 0 && seat < G_.n && G_.role[seat] == 5 && G_.pendingHunter == seat;
  if (canAct) {
    const pt = phase == 2 ? '投出你要放逐的人' : '选择目标';
    out += '{"yours":true,"text":"' + pt + '","actions":[';
    let firstA = true;
    if (phase == 0 || phase == 1 || phase == 3) {
      const at = phase == 0 ? 'kill' : phase == 1 ? 'check' : 'vote';
      out += '{"type":"' + at + '","label":"选择目标","target":{"kind":"player","targets":[';
      let first = true;
      for (let s2 = 0; s2 < G_.n; s2++) {
        if (!G_.alive[s2]) continue;
        if (phase == 0) { if (isWolf(G_.role[s2])) continue; }          // wolves may not kill a wolf
        else { if (s2 == seat) continue; }                              // check/poison/vote: not yourself
        if (!first) out += ',';
        first = false;
        out += s2.toString();
      }
      out += ']}}'; firstA = false;
    } else {
      // witch: heal (if potion + night kill), poison (if potion), pass
      if (G_.healPotion > 0 && G_.nightKill >= 0) { out += '{"type":"heal","label":"使用解药"}'; firstA = false; }
      if (G_.poisonPotion > 0) {
        if (!firstA) out += ',';
        out += '{"type":"poison","label":"使用毒药","target":{"kind":"player","targets":[';
        let first = true;
        for (let s2 = 0; s2 < G_.n; s2++) { if (!G_.alive[s2] || s2 == seat) continue; if (!first) out += ','; first = false; out += s2.toString(); }
        out += ']}}'; firstA = false;
      }
      if (!firstA) out += ',';
      out += '{"type":"pass","label":"跳过"}'; firstA = false;
    }
    if (canShoot) {
      if (!firstA) out += ',';
      out += '{"type":"shoot","label":"开枪","target":{"kind":"player","targets":[';
      let first = true;
      for (let s2 = 0; s2 < G_.n; s2++) { if (!G_.alive[s2] || s2 == seat) continue; if (!first) out += ','; first = false; out += s2.toString(); }
      out += ']}}';
    }
    out += ']}';
  } else if (canShoot) {
    out += '{"yours":true,"text":"选择目标","actions":[{"type":"shoot","label":"开枪","target":{"kind":"player","targets":[';
    let first = true;
    for (let s2 = 0; s2 < G_.n; s2++) { if (!G_.alive[s2] || s2 == seat) continue; if (!first) out += ','; first = false; out += s2.toString(); }
    out += ']}}]}';
  } else out += 'null';
  out += ',"over":';
  out += G_.over == -2 ? 'null' : '{"winner":' + (G_.over == -1 ? '-1' : G_.over.toString()) + ',"text":"' + (G_.winText == 1 ? '村民阵营胜利' : '狼人阵营胜利') + '"}';
  out += ',"x":{"phase":' + G_.phase.toString() + ',"nightKill":' + G_.nightKill.toString() + ',"poison":' + G_.poison.toString() + ',"healPotion":' + G_.healPotion.toString() + ',"poisonPotion":' + G_.poisonPotion.toString() + ',"pendingHunter":' + G_.pendingHunter.toString() + ',"winText":' + G_.winText.toString() + ',"alive":[';
  for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += (G_.alive[s] ? '1' : '0'); }
  out += '],"roles":['; for (let s = 0; s < G_.n; s++) { if (s) out += ','; out += '"' + roleName(G_.role[s]) + '"'; }
  out += ']}';
  out += '}';
  return putStr(out);
}
