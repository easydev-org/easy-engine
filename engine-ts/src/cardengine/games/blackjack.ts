// Game 1 — Blackjack (21点). Multi-seat vs a dealer. Each seat: Hit / Stand. Dealer plays last (hit ≤16).
// Uses the generic GameModule contract so the shared server+UI host it unchanged.
import type { GameState, PlayerId, CardDef } from '../core.js';
import { entity, area, inArea } from '../state.js';
import { registerGame, type GameModule, type GameView, type CardView } from './module.js';
import { buildGame, makeCard, draw, shuffleIds, cardView } from './lib.js';

const CARDS: Record<string, CardDef> = {};
for (const r of ['A','2','3','4','5','6','7','8','9','10','J','Q','K']) CARDS[`c_${r}`] = { key: `c_${r}`, name: r, kind: 'card', data: { rank: r } };
const SUITS = ['♠','♥','♣','♦'];

/** Blackjack value: A=11 or 1, face=10. */
export function bjValue(g: GameState, ids: number[]): number {
  let total = 0, aces = 0;
  for (const id of ids) {
    const e = entity(g, id); if (!e) continue;
    const r = String(e.data.rank);
    if (r === 'A') { aces++; total += 11; }
    else if (r === 'K' || r === 'Q' || r === 'J' || r === '10') total += 10;
    else total += Number(r) || 0;
  }
  while (total > 21 && aces > 0) { total -= 10; aces--; }
  return total;
}

function buildDeck(g: GameState, copies = 2) {
  for (let c = 0; c < copies; c++) for (const key of Object.keys(CARDS)) {
    const r = key.slice(2);
    for (let s = 0; s < 4; s++) makeCard(g, 0, CARDS[key]!, SUITS[s]!, r);
  }
  // all dealt cards live in a single shared 'shoe' for simplicity: move deck0 -> shoe
  const shoe = g.shared.shoe!;
  for (const id of area(g, 0, 'deck').items.slice()) {
    const e = entity(g, id)!; e.area = 'shoe';
    area(g, 0, 'deck').items = area(g, 0, 'deck').items.filter((x) => x !== id);
    shoe.items.push(id);
  }
  shuffleIds(g, shoe.items);
}

function dealTo(g: GameState, seat: PlayerId, toDealer = false): number | undefined {
  const src = g.shared.shoe!;
  const id = src.items.shift();
  if (id === undefined) return undefined;
  const e = entity(g, id)!;
  if (toDealer) { const d = g.shared.dealer!; d.items.push(id); e.area = 'dealer'; }
  else { area(g, seat, 'hand').items.push(id); e.area = 'hand'; }
  return id;
}

export const blackjack: GameModule = {
  id: 'blackjack', title: '21点 Blackjack', minSeats: 1, maxSeats: 6,
  create(seed, seats = 2) {
    const g = buildGame({
      seed, seats,
      cards: CARDS,
      areas: [{ id: 'deck', order: 'top' }, { id: 'hand', order: 'end' }, { id: 'discard' }],
      shared: ['shoe', 'dealer'],
      statDefs: [{ id: 'maxHp', kind: 'capacity', default: 1 }, { id: 'hp', capOf: 'maxHp', role: 'health' }],
      heroStats: () => ({}),
    });
    buildDeck(g, 2);
    // deal 2 to each seat, 2 to dealer
    for (let i = 0; i < seats; i++) { dealTo(g, i); dealTo(g, i); }
    dealTo(g, 0, true); dealTo(g, 0, true); // dealer
    g.flow.actor = 0; g.vars.phase = 0; // 0 playing, 1 dealer, 2 done
    g.vars.standing = 0;
    return g;
  },
  view(g, viewer): GameView {
    const dealerIds = g.shared.dealer!.items;
    // hide dealer's second card until phase>=1
    const reveal = (g.vars.phase ?? 0) >= 1;
    const dealerCards: CardView[] = dealerIds.map((id, i) => (i === 1 && !reveal) ? { uid: id, name: '?', kind: 'hidden' } : cardView(entity(g, id) as never));
    const seats = g.players.map((p) => {
      const ids = inArea(g, p.id, 'hand').map((e) => e.id);
      const val = bjValue(g, ids);
      return {
        seat: p.id, name: p.name, alive: true,
        status: [`合计 ${val}`, ids.length >= 2 && val === 21 ? 'BLACKJACK!' : (val > 21 ? 'BUST' : '')].filter(Boolean),
        handCount: ids.length, hand: viewer === p.id ? ids.map((id) => cardView(entity(g, id) as never)) : [],
      };
    });
    const me = viewer ?? -1;
    const myVal = me >= 0 ? bjValue(g, inArea(g, me, 'hand').map((e) => e.id)) : 0;
    const active = (g.vars.phase ?? 0) === 0 && g.flow.actor !== null;
    const myTurn = active && g.flow.actor === me && myVal < 21;
    return {
      game: 'blackjack', title: '21点', you: me,
      seats, table: dealerCards,
      chips: [`庄家 ${reveal ? bjValue(g, dealerIds) : '?'}`, `牌靴 ${g.shared.shoe!.items.length}`],
      turn: { actor: g.flow.actor, step: (g.vars.phase ?? 0) === 0 ? '要牌/停牌' : ((g.vars.phase ?? 0) === 1 ? '庄家' : '结束'), round: 1 },
      prompt: myTurn ? { yours: true, text: `你的点数 ${myVal}。要牌还是停牌？`, actions: [{ type: 'hit', label: '要牌' }, { type: 'stand', label: '停牌' }] } : null,
      over: (g.vars.phase ?? 0) === 2 ? { winner: (g.vars.winner === -2 ? 'draw' : g.vars.winner) as never, text: resultText(g) } : null,
    };
  },
  intent(g, msg, seat): string | undefined {
    if ((g.vars.phase ?? 0) !== 0) return 'round over';
    if (g.flow.actor !== seat) return 'not your turn';
    const myIds = inArea(g, seat, 'hand').map((e) => e.id);
    if (msg.type === 'hit') {
      dealTo(g, seat);
      const val = bjValue(g, myIds);
      if (val > 21) advanceSeat(g); // bust -> stand
      else if (val === 21) advanceSeat(g);
      return undefined;
    }
    if (msg.type === 'stand') { advanceSeat(g); return undefined; }
    return 'unknown action';
  },
};

function advanceSeat(g: GameState) {
  const next = (g.flow.actor! + 1) % g.players.length;
  if (next === 0) { g.vars.phase = 1; dealerPlay(g); g.vars.phase = 2; }
  else g.flow.actor = next;
}
function dealerPlay(g: GameState) {
  const ids = () => g.shared.dealer!.items;
  while (bjValue(g, ids()) < 17) dealTo(g, 0, true);
  const dv = bjValue(g, ids());
  let best = -1; let bestSeat = -2; // -2 = draw
  for (const p of g.players) {
    const v = bjValue(g, inArea(g, p.id, 'hand').map((e) => e.id));
    if (v <= 21 && (dv > 21 ? true : v > dv)) { if (v > best) { best = v; bestSeat = p.id; } }
  }
  g.vars.winner = bestSeat;
  const winner = bestSeat === -2 ? 'draw' : (bestSeat >= 0 ? bestSeat : 'draw');
  (g.over as unknown) = { winner };
}
function resultText(g: GameState): string {
  const w = g.vars.winner;
  if (w === -2 || w === undefined) return '平局';
  const dv = bjValue(g, g.shared.dealer!.items);
  return `庄家 ${dv}，${g.players[w as number]?.name ?? ''} 胜`;
}

registerGame(blackjack);
