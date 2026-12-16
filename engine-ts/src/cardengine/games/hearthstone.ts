// Game 8 — 炉石传说-style (wraps the default Hearthstone-like ruleset: hp/atk/mana, minions on board,
// weapons, spells, hero power). 2 players. Adapts the existing ruleset to the generic contract.
import type { GameState, PlayerId } from '../core.js';
import '../behaviours.js'; // registers play/attack/heroPower/chooseOne
import '../combat.js';    // registers damage/heal/death
import { createGame, endTurn, act, inArea } from '../ruleset.js';
import { stat } from '../resolution.js';
import { resource } from '../state.js';
import { registerGame, type GameModule, type GameView } from './module.js';
import { cardView } from './lib.js';

function checkOver(g: GameState): void {
  if (g.over) return;
  const hp0 = stat(g, g.entities.get(g.players[0]!.hero)!, 'hp');
  const hp1 = stat(g, g.entities.get(g.players[1]!.hero)!, 'hp');
  if (hp0 <= 0 && hp1 <= 0) g.over = { winner: 'draw' };
  else if (hp0 <= 0) g.over = { winner: 1 };
  else if (hp1 <= 0) g.over = { winner: 0 };
}

export const hearthstoneMod: GameModule = {
  id: 'hearthstone', title: '炉石传说 (Hearthstone-like)', minSeats: 2, maxSeats: 2,
  create(seed) { return createGame({ seed: seed >>> 0 }); },
  view(g, viewer): GameView {
    checkOver(g);
    const seats = g.players.map((p) => {
      const hero = g.entities.get(p.hero)!;
      const board = inArea(g, p.id, 'board');
      return {
        seat: p.id, name: p.name, alive: stat(g, hero, 'hp') > 0,
        status: [`HP ${stat(g, hero, 'hp')}`, `法力 ${resource(g, p.id, 'mana').cur}/${resource(g, p.id, 'mana').max}`],
        handCount: inArea(g, p.id, 'hand').length,
        hand: viewer === p.id ? inArea(g, p.id, 'hand').map((e) => cardView(e as never)) : [],
        zones: { 随从: board.map((e) => ({ uid: e.id, name: `${e.name} ${stat(g, e, 'atk')}/${stat(g, e, 'hp')}`, note: (e.resources?.actions?.cur ?? 0) > 0 ? '⚔' : 'zzz' })) },
      };
    });
    const isTurn = viewer !== null && g.turn.active === viewer && !g.over;
    return {
      game: 'hearthstone', title: '炉石传说', you: viewer ?? -1, seats, table: [],
      chips: [`回合 ${g.turn.number}`],
      turn: { actor: g.turn.active, step: 'main', round: g.turn.number },
      prompt: isTurn ? { yours: true, text: '出牌 / 攻击 / 结束回合', actions: [{ type: 'end', label: '结束回合' }] } : null,
      over: g.over ? { winner: g.over.winner as never, text: g.over.winner === 'draw' ? '平局' : `${g.players[g.over.winner as number]?.name} 胜` } : null,
    };
  },
  intent(g, msg, seat) {
    const finish = (r?: string) => { checkOver(g); return r; };
    if (msg.type === 'end') { if (g.turn.active !== seat) return 'not your turn'; endTurn(g); return finish(); }
    if (msg.type === 'play' || msg.type === 'attack' || msg.type === 'heroPower' || msg.type === 'chooseOne') {
      const r = act(g, { type: msg.type, actor: Number(msg.actor), player: seat, ...(msg.target ? { target: msg.target as never } : {}), ...(msg.choice !== undefined ? { choice: Number(msg.choice) } : {}) });
      return finish(r.ok ? undefined : r.reason);
    }
    return 'unknown';
  },
};
registerGame(hearthstoneMod);
