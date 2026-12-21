// Game 2 — UNO. Discard a legal card (match color/number, or wild); draw if you can't. First to empty wins.
import type { GameState, PlayerId } from '../core.js';
import { area, inArea, entity } from '../state.js';
import { registerGame, type GameModule, type GameView } from './module.js';
import { buildGame, makeCard, shuffleIds, cardView } from './lib.js';
import { randInt } from '../state.js';

const COLORS = ['red', 'yellow', 'green', 'blue'];
const NUMS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const CARD_DEFS: Record<string, { key: string; name: string; kind: string }> = {};
function def(key: string, name: string) { CARD_DEFS[key] = { key, name, kind: 'uno' }; }
for (const n of NUMS) def(`n${n}`, n);
for (const k of ['skip', 'reverse', 'draw2']) def(k, k);
def('wild', 'wild');
def('wild4', 'wild4');
const ALL = Object.keys(CARD_DEFS);

function newUno(g: GameState, seats: number) {
  const copies = seats <= 2 ? 2 : seats <= 4 ? 3 : 4; // enough cards for the seat count
  for (let c = 0; c < copies; c++) for (const key of ALL) {
    const d = CARD_DEFS[key]!;
    const id = g.counters.nextId++;
    g.entities.set(id, { id, def: key, name: d.name, owner: 0, area: 'deck', stats: {}, tags: new Set(), data: { kind: 'uno', color: key === 'wild' || key === 'wild4' ? 'wild' : COLORS[randInt(g, 4)]! }, damage: 0 });
    g.shared.shoe!.items.push(id);
  }
  const deck = g.shared.shoe!;
  shuffleIds(g, deck.items);
  // deal 7 each
  for (let i = 0; i < seats; i++) for (let k = 0; k < 7; k++) drawShared(g, i);
  // flip first non-wild
  let top = deck.items.pop();
  let guard = 0;
  while (top !== undefined && String(entity(g, top)!.data.color) === 'wild' && guard++ < 30) { deck.items.unshift(top); top = deck.items.pop(); }
  if (top === undefined) return; // pathological: no cards
  discard(g).push(top); entity(g, top)!.area = 'discard';
  setActiveColor(g, colorOf(g, top)); // active color = the flipped card's color
  g.flow.actor = 0; g.flow.queue = [];
}
function discard(g: GameState): number[] { return g.shared.pile!.items; }
function drawShared(g: GameState, p: PlayerId): number | undefined { const id = g.shared.shoe!.items.pop(); if (id === undefined) return undefined; area(g, p, 'hand').items.push(id); entity(g, id)!.area = 'hand'; return id; }
function colorOf(g: GameState, id: number): string { return String(entity(g, id)!.data.color); }
function activeColor(g: GameState): string { const i = Number(g.vars.activeColor ?? 0); return COLORS[i] ?? 'wild'; }
function setActiveColor(g: GameState, name: string): void { const i = COLORS.indexOf(name); if (i >= 0) g.vars.activeColor = i; }
function topOf(g: GameState): number { return discard(g)[discard(g).length - 1]!; }
function legal(g: GameState, id: number): boolean {
  const e = entity(g, id)!; const top = entity(g, topOf(g))!;
  const col = String(e.data.color); const rank = String(e.data.rank);
  if (col === 'wild') return true;                       // wild always playable
  return col === activeColor(g) || e.name === top.name;
}
function nextSeat(g: GameState): number { const n = g.players.length; let a = g.flow.actor!; a = (a + (g.vars.dir === -1 ? n - 1 : 1)) % n; return a; }

export const uno: GameModule = {
  id: 'uno', title: 'UNO', minSeats: 2, maxSeats: 6,
  create(seed, seats = 2) {
    const cards: Record<string, never> = {}; for (const k of ALL) cards[k] = { key: k, name: CARD_DEFS[k]!.name, kind: 'uno' } as never;
    const g = buildGame({ seed, seats, cards: cards as never, areas: [{ id: 'deck' }, { id: 'hand' }, { id: 'discard' }], shared: ['shoe', 'pile'], heroStats: () => ({}) });
    g.vars.dir = 1; g.vars.topColor = 0;
    newUno(g, seats);
    return g;
  },
  view(g, viewer): GameView {
    const seats = g.players.map((p) => ({
      seat: p.id, name: p.name, alive: true, status: [inArea(g, p.id, 'hand').length === 1 ? 'UNO!' : ''],
      handCount: inArea(g, p.id, 'hand').length,
      hand: viewer === p.id ? inArea(g, p.id, 'hand').map((e) => ({ ...cardView(e as never), note: String(entity(g, e.id)!.data.color) })) : [],
    }));
    const top = entity(g, topOf(g))!;
    const isTurn = viewer !== null && g.flow.actor === viewer && !g.over;
    return {
      game: 'uno', title: 'UNO', you: viewer ?? -1, seats,
      table: [{ uid: top.id, name: top.name, suit: colorOf(g, top.id)[0]?.toUpperCase(), note: colorOf(g, top.id) }],
      chips: [`弃牌堆 ${discard(g).length}`, `牌堆 ${g.shared.shoe!.items.length}`, `方向 ${g.vars.dir === -1 ? '←' : '→'}`, `当前色 ${activeColor(g)}`],
      turn: { actor: g.flow.actor ?? null, step: '出牌', round: 1 },
      prompt: isTurn ? (() => {
        const hand = inArea(g, viewer!, 'hand');
        const legalIds = hand.filter((e) => legal(g, e.id)).map((e) => e.id);
        const actions: NonNullable<GameView['prompt']>['actions'] = [{ type: 'play', label: '出牌', select: { from: 'hand', min: 1, max: 1 }, choices: legalIds }];
        for (const e of hand) {
          if (String(entity(g, e.id)!.data.color) !== 'wild') continue;
          for (const col of COLORS) actions.push({ type: 'play', label: col, select: { from: 'hand', min: 1, max: 1 }, choices: [e.id], payload: { color: col } });
        }
        actions.push({ type: 'draw', label: '摸牌' });
        return { yours: true, text: '选一张能出的牌，或摸牌', actions };
      })() : null,
      over: g.over ? { winner: g.over.winner as never, text: g.over.winner === 'draw' ? '平局' : `${g.players[g.over.winner as number]?.name} 胜` } : null,
    };
  },
  intent(g, msg, seat) {
    if (g.over) return 'game over';
    if (g.flow.actor !== seat) return 'not your turn';
    if (msg.type === 'play') {
      const id = Number(msg.uid); const e = entity(g, id);
      if (!e || e.area !== 'hand' || e.owner !== seat) return 'not your card';
      if (!legal(g, id)) return 'illegal card';
      // move to pile
      const isWild = String(e.data.color) === 'wild';
      const wantColor = String(msg.color ?? '');
      if (isWild && !COLORS.includes(wantColor as never)) return 'wild needs a color (red/yellow/green/blue)';
      area(g, seat, 'hand').items = area(g, seat, 'hand').items.filter((x) => x !== id);
      discard(g).push(id); e.area = 'discard';
      setActiveColor(g, isWild ? wantColor : colorOf(g, id));
      applyUno(g, String(e.data.name), id);
      return undefined;
    }
    if (msg.type === 'draw') {
      if (!drawShared(g, seat)) { // empty deck: reshuffle pile
        const pile = discard(g); const topId = pile.pop()!;
        while (pile.length) { const x = pile.pop()!; g.shared.shoe!.items.push(x); entity(g, x)!.area = 'deck'; }
        pile.push(topId); shuffleIds(g, g.shared.shoe!.items); drawShared(g, seat);
      }
      g.flow.actor = nextSeat(g);
      return undefined;
    }
    return 'unknown';
  },
};

function applyUno(g: GameState, name: string, id: number) {
  const n = g.players.length;
  const player = entity(g, id)!.owner;
  // win check FIRST (the player who just played)
  if (inArea(g, player, 'hand').length === 0) { g.over = { winner: player }; return; }
  if (name === 'reverse') g.vars.dir = (g.vars.dir === -1 ? 1 : -1);
  else if (name === 'skip') { g.flow.actor = (nextSeat(g) + (g.vars.dir === -1 ? n - 1 : 1)) % n; return; }
  else if (name === 'draw2') { const victim = nextSeat(g); drawShared(g, victim); drawShared(g, victim); g.flow.actor = (victim + (g.vars.dir === -1 ? n - 1 : 1)) % n; return; }
  else if (name === 'wild4') { const victim = nextSeat(g); for (let i = 0; i < 4; i++) drawShared(g, victim); g.flow.actor = (victim + (g.vars.dir === -1 ? n - 1 : 1)) % n; return; }
  g.flow.actor = nextSeat(g);
}

registerGame(uno);
