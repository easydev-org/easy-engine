// Game 7 — 三国杀 (wraps the existing full ruleset in cardengine/sanguosha.ts as a GameModule).
// This is the HARDEST game and its rules already exist; we simply adapt it to the generic contract so the
// one server + UI host it. (plays 杀/闪/桃/装备/决斗, distance, 濒死求桃, win conditions.)
import type { GameState, PlayerId } from '../core.js';
import { createSanguosha, viewOf, sgEndTurn } from '../sanguosha.js';
import { perform, pass } from '../effects.js';
import { registerGame, type GameModule, type GameView } from './module.js';

export const sanguoshaMod: GameModule = {
  id: 'sanguosha', title: '三国杀', minSeats: 4, maxSeats: 4,
  create(seed) {
    return createSanguosha({ seed: seed >>> 0 });
  },
  view(g, viewer): GameView {
    const v = viewOf(g, viewer);
    return {
      game: 'sanguosha', title: '三国杀', you: v.seat ?? (viewer ?? -1),
      seats: v.players.map((p) => ({
        seat: p.seat, name: p.name, alive: p.alive,
        status: [`${p.hp}/${p.maxHp}`, p.identity, ...(p.equip.map((e) => e.name))],
        handCount: p.handCount,
        hand: p.hand.map((c) => ({ uid: c.uid, name: c.name, kind: c.kind, suit: c.suit, rank: String(c.rank) })),
      })),
      table: [],
      chips: [`回合 ${v.turn.number}`, `阶段 ${v.turn.phase}`, `剩牌 ${v.deckCount}`],
      turn: { actor: v.turn.active, step: v.turn.phase, round: v.turn.number },
      prompt: v.prompt && v.prompt.yours ? { yours: true, text: v.prompt.reason, actions: [{ type: 'pass', label: '放弃' }] } : (v.prompt ? { yours: false, text: `${v.players[v.prompt.player]?.name} 正在响应`, actions: [] } : null),
      over: v.over ? { winner: v.over.winner as never, text: v.over.winner === 'draw' ? '平局' : `${v.players[v.over.winner as number]?.name} 胜` } : null,
    };
  },
  intent(g, msg, seat) {
    if (msg.type === 'end') { if (g.turn.active !== seat) return '不是你的回合'; sgEndTurn(g); return undefined; }
    if (msg.type === 'pass') { if (g.prompt && g.prompt.player === seat) { pass(g, seat); return undefined; } return 'no window'; }
    if (msg.type === 'act') {
      const a = msg.action as { type: string; actor: number; target?: import('../core.js').Target; choice?: number };
      const ent = g.entities.get(a.actor); if (!ent) return 'no such card';
      const r = perform(g, { type: a.type, actor: a.actor, player: ent.owner, ...(a.target ? { target: a.target } : {}), ...(a.choice !== undefined ? { choice: a.choice } : {}) });
      return r.ok ? undefined : r.reason;
    }
    return 'unknown';
  },
};
registerGame(sanguoshaMod);
