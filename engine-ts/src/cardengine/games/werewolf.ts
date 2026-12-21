// Game 10 — 狼人杀 Werewolf. Roles: 狼人×2 / 预言家 / 女巫(1解药+1毒药) / 猎人(死亡带人) / 村民.
// Phases: night → wolves kill → seer check → witch (heal/poison) → day plurality vote. Hunter shoots when
// killed (except by poison). Villagers win when all wolves dead; wolves win at parity.
import type { GameState, PlayerId } from '../core.js';
import { registerGame, type GameModule, type GameView } from './module.js';
import { buildGame } from './lib.js';
import { randInt } from '../state.js';

const ROLES = ['狼人', '狼人', '村民', '预言家', '女巫', '猎人'];
function assignRoles(g: GameState, seats: number) {
  const roles = ROLES.slice(0, seats);
  // shuffle roles
  for (let i = roles.length - 1; i > 0; i--) { const j = randInt(g, i + 1); [roles[i], roles[j]] = [roles[j]!, roles[i]!]; }
  for (let i = 0; i < seats; i++) g.vars[`role${i}`] = 0; // store role index? use vars as numbers won't hold strings
  for (let i = 0; i < seats; i++) { g.entities.set(1000 + i, { id: 1000 + i, name: 'role', owner: i, area: 'role', stats: {}, tags: new Set(), data: { role: roles[i]!, alive: true }, damage: 0 }); }
}
function alive(g: GameState, p: number): boolean { return !!g.entities.get(1000 + p)?.data.alive; }
function role(g: GameState, p: number): string { return String(g.entities.get(1000 + p)?.data.role ?? ''); }
function kill(g: GameState, p: number) { const e = g.entities.get(1000 + p)!; e.data.alive = false; }
function wolves(g: GameState): number[] { return g.players.map((p) => p.id).filter((i) => alive(g, i) && role(g, i) === '狼人'); }
function villagers(g: GameState): number[] { return g.players.map((p) => p.id).filter((i) => alive(g, i) && role(g, i) !== '狼人'); }
function resolveDeath(g: GameState, p: number, canShoot: boolean) {
  if (!alive(g, p)) return;
  kill(g, p);
  if (role(g, p) === '猎人' && canShoot) g.vars.pendingHunter = p; // hunter takes a shot (owner decides later)
}
function checkWin(g: GameState) {
  const w = wolves(g).length, v = villagers(g).length;
  if (w === 0) { g.over = { winner: 'draw' }; g.vars.winText = 1; }
  else if (w >= v) { g.over = { winner: wolves(g)[0]! }; g.vars.winText = 2; }
}

// Advance past a night phase whose acting role is dead or missing (e.g. the witch was lynched), so the game
// can never stall waiting for a dead role. Also handles the hunter shot window (pendingHunter).
function advancePhase(g: GameState): void {
  let guard = 0;
  while (!g.over && guard++ < 8) {
    const phase = g.vars.phase ?? 0;
    if (phase === 1) {
      const seerAlive = g.players.some((p) => alive(g, p.id) && role(g, p.id) === '预言家');
      if (!seerAlive) { g.vars.phase = 2; continue; }
      return;
    }
    if (phase === 2) {
      const witchAlive = g.players.some((p) => alive(g, p.id) && role(g, p.id) === '女巫');
      if (!witchAlive) { g.vars.phase = 3; continue; }
      return;
    }
    return;
  }
}

export const werewolf: GameModule = {
  id: 'werewolf', title: '狼人杀', minSeats: 6, maxSeats: 6,
  create(seed, seats = 6) {
    const g = buildGame({ seed, seats, cards: {}, areas: [{ id: 'deck' }, { id: 'hand' }], heroStats: () => ({}) });
    assignRoles(g, seats);
    g.vars.phase = 0; // 0 wolves, 1 seer, 2 witch, 3 day-vote
    g.vars.nightKill = -1; g.vars.poison = -1; g.vars.votes = 0;
    g.vars.healPotion = 1; g.vars.poisonPotion = 1;
    g.flow.actor = 0;
    return g;
  },
  view(g, viewer): GameView {
    const seats = g.players.map((p) => ({
      seat: p.id, name: p.name, alive: alive(g, p.id),
      status: [alive(g, p.id) ? '' : '阵亡'].filter(Boolean),
      handCount: 0, hand: [],
    }));
    const phase = g.vars.phase ?? 0;
    const phaseName = phase === 0 ? '夜晚·狼人行动' : phase === 1 ? '夜晚·预言家查验' : phase === 2 ? '夜晚·女巫行动' : '白天·投票';
    const myRole = viewer !== null ? role(g, viewer) : '';
    const canAct = viewer !== null && alive(g, viewer) && ((phase === 0 && myRole === '狼人') || (phase === 1 && myRole === '预言家') || (phase === 2 && myRole === '女巫') || phase === 3);
    // prompt actions (mirrors the wasm gview): legal targets for the current phase + heal/poison/pass/shoot
    let actions: { type: string; label: string; target?: { kind: 'player'; targets: number[] } }[] = [];
    if (canAct && viewer !== null) {
      if (phase === 0 || phase === 1 || phase === 3) {
        const at = phase === 0 ? 'kill' : phase === 1 ? 'check' : 'vote';
        const targets = g.players.filter((p) => alive(g, p.id) && p.id !== viewer && !(phase === 0 && role(g, p.id) === '狼人')).map((p) => p.id);
        if (targets.length) actions.push({ type: at, label: '选择目标', target: { kind: 'player', targets } });
      } else if (phase === 2) {
        // witch: heal (if potion + night kill), poison (if potion), or pass
        if ((g.vars.healPotion ?? 0) > 0 && (g.vars.nightKill ?? -1) >= 0) actions.push({ type: 'heal', label: '使用解药' });
        if ((g.vars.poisonPotion ?? 0) > 0) {
          const targets = g.players.filter((p) => alive(g, p.id) && p.id !== viewer).map((p) => p.id);
          if (targets.length) actions.push({ type: 'poison', label: '使用毒药', target: { kind: 'player', targets } });
        }
        actions.push({ type: 'pass', label: '跳过' });
      }
      if (myRole === '猎人' && g.vars.pendingHunter === viewer) {
        const targets = g.players.filter((p) => alive(g, p.id) && p.id !== viewer).map((p) => p.id);
        if (targets.length) actions.push({ type: 'shoot', label: '开枪', target: { kind: 'player', targets } });
      }
    }
    return {
      game: 'werewolf', title: '狼人杀', you: viewer ?? -1, seats, table: [],
      chips: [phaseName, ...(viewer !== null ? [`你的身份 ${myRole}`] : []), ...(phase === 2 && viewer !== null && myRole === '女巫' && (g.vars.nightKill ?? -1) >= 0 ? [`今晚被杀: ${g.players[g.vars.nightKill as number]?.name}`] : [])],
      turn: { actor: null, step: phaseName, round: phase <= 1 ? 1 : 2 },
      prompt: (canAct || (viewer !== null && myRole === '猎人' && g.vars.pendingHunter === viewer)) && viewer !== null ? { yours: true, text: phase === 2 ? '投出你要放逐的人' : '选择目标', actions: actions as never } : null,
      over: g.over ? { winner: g.over.winner as never, text: (g.vars.winText ?? 0) === 1 ? '村民阵营胜利' : (g.vars.winText === 2 ? '狼人阵营胜利' : '结束') } : null,
    };
  },
  intent(g, msg, seat) {
    if (g.over) return 'game over';
    // the hunter may shoot after dying (pendingHunter), so the dead-seat gate must not block that
    if (msg.type === 'shoot' && role(g, seat) === '猎人' && g.vars.pendingHunter === seat) {
      const t = Number(msg.target); if (!alive(g, t)) return 'bad target';
      kill(g, t); g.vars.pendingHunter = -1; checkWin(g); return undefined;
    }
    if (!alive(g, seat)) return 'you are dead';
    const phase = g.vars.phase ?? 0;
    if (msg.type === 'kill' && phase === 0 && role(g, seat) === '狼人') {
      const t = Number(msg.target); if (!alive(g, t) || role(g, t) === '狼人') return 'bad target';
      g.vars.nightKill = t; g.vars.phase = 1; advancePhase(g); return undefined;
    }
    if (msg.type === 'check' && phase === 1 && role(g, seat) === '预言家') {
      const t = Number(msg.target); g.vars.lastCheck = t; g.vars.lastCheckWolf = role(g, t) === '狼人' ? 1 : 0; g.vars.phase = 2; advancePhase(g); return undefined;
    }
    if (phase === 2 && role(g, seat) === '女巫') {
      if (msg.type === 'heal') { const k = g.vars.nightKill ?? -1; if ((g.vars.healPotion ?? 0) > 0 && k >= 0) { g.vars.healPotion = 0; g.vars.nightKill = -1; } g.vars.phase = 3; return undefined; }
      if (msg.type === 'poison') { const t = Number(msg.target); if ((g.vars.poisonPotion ?? 0) > 0 && alive(g, t)) { g.vars.poisonPotion = 0; g.vars.poison = t; } g.vars.phase = 3; return undefined; }
      if (msg.type === 'pass') { g.vars.phase = 3; return undefined; }
      return 'witch: heal/poison/pass';
    }
    if (msg.type === 'shoot' && role(g, seat) === '猎人' && g.vars.pendingHunter === seat) {
      const t = Number(msg.target); if (!alive(g, t)) return 'bad target';
      kill(g, t); g.vars.pendingHunter = -1; checkWin(g); return undefined;
    }
    if (msg.type === 'vote' && phase === 3) {
      const t = Number(msg.target); if (!alive(g, t)) return 'bad target';
      // collect one vote per alive player; when all have voted, tally plurality
      const votes: Record<string, number> = JSON.parse(String(g.entities.get(999)?.data.votes ?? '{}'));
      if (votes[String(seat)] !== undefined) return 'already voted';
      votes[String(seat)] = t;
      g.entities.set(999, { id: 999, name: 'votes', owner: 0, area: 'meta', stats: {}, tags: new Set(), data: { kind: 'meta', votes: JSON.stringify(votes) }, damage: 0 });
      const aliveCount = g.players.filter((p) => alive(g, p.id)).length;
      const castCount = Object.keys(votes).filter((k) => alive(g, Number(k))).length;
      if (castCount >= aliveCount) {
        // tally
        const tally: Record<string, number> = {};
        for (const [, tgt] of Object.entries(votes)) if (alive(g, tgt)) tally[String(tgt)] = (tally[String(tgt)] ?? 0) + 1;
        let best = 0, bestCount = 0, tie = false;
        for (const [k, c] of Object.entries(tally)) { if (c > bestCount) { best = Number(k); bestCount = c; tie = false; } else if (c === bestCount) tie = true; }
        if (!tie && bestCount > 0) resolveDeath(g, best, false); // plurality lynch; tie => no lynch
        checkWin(g);
        if (!g.over) {
          const nk = g.vars.nightKill ?? -1;
          if (nk >= 0) { resolveDeath(g, nk, false); }
          const po = g.vars.poison ?? -1;
          if (po >= 0) { resolveDeath(g, po, true); } // poisoned hunter cannot shoot
          checkWin(g);
          g.vars.nightKill = -1; g.vars.poison = -1; g.vars.phase = 0; g.entities.delete(999); advancePhase(g);
        }
      }
      return undefined;
    }
    return 'unknown';
  },
};
registerGame(werewolf);
