// Game 11 — Gomoku (五子棋). 15×15 grid; players alternate placing a stone on any EMPTY intersection;
// first to get 5 in a row (horizontal / vertical / either diagonal) wins; board full → draw.
//
// This is the reference example for BOARD games in the generic turn-based engine:
//   · the board is a shared GRID area; stones are entities carrying a `slot` (r*15+c);
//   · EMPTY cells are NOT entities — `view.cells` emits clickable cell proxies (stable uid = slot+1),
//     and the prompt's target.targets lists only the LEGAL (empty) cell uids;
//   · the intent targets a SLOT: { type:'place', target: cellUid } (no object required at destination).
import type { GameState, PlayerId } from '../core.js';
import { area, entity, occupant } from '../state.js';
import { registerGame, type GameModule, type GameView, type CellView } from './module.js';
import { buildGame } from './lib.js';

export const SIZE = 15;
export const BLACK = 0, WHITE = 1;

const STONE_DEFS = {
  stone: { key: 'stone', name: '子', kind: 'piece' },
} as const;

export function cellSlot(r: number, c: number): number { return r * SIZE + c; }
export function cellUid(slot: number): number { return slot + 1; }

function board(g: GameState): number[] { return g.shared.board!.items; }
function placedSlot(g: GameState): Map<number, number> {
  const out = new Map<number, number>();
  for (const id of board(g)) { const e = entity(g, id); if (e && e.slot !== undefined) out.set(Number(e.slot), id); }
  return out;
}
export function stoneAt(g: GameState, r: number, c: number): { id: number; owner: number } | undefined {
  const e = occupant(g, 0, 'board', cellSlot(r, c));
  return e ? { id: e.id, owner: e.owner } : undefined;
}
/** 5-in-a-row through (r,c) for owner; returns true when someone won. */
export function fiveInRow(g: GameState, r: number, c: number, owner: number): boolean {
  const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]] as const;
  for (const [dr, dc] of dirs) {
    let n = 1;
    for (const s of [1, -1]) {
      let rr = r + dr * s, cc = c + dc * s;
      while (rr >= 0 && rr < SIZE && cc >= 0 && cc < SIZE && stoneAt(g, rr, cc)?.owner === owner) { n++; rr += dr * s; cc += dc * s; }
    }
    if (n >= 5) return true;
  }
  return false;
}

export const gomoku: GameModule = {
  id: 'gomoku', title: '五子棋', minSeats: 2, maxSeats: 2,
  create(seed, seats = 2) {
    const g = buildGame({
      seed, seats, cards: STONE_DEFS as never,
      areas: [{ id: 'hero', inPlay: false }, { id: 'deck', order: 'top' }, { id: 'hand', order: 'end' }, { id: 'discard', order: 'end' }], shared: ['board'], heroStats: () => ({}),
      phases: ['play'], vars: { last: -1 },
    });
    // mark the shared board as a 15×15 grid (rules read it for coordinates; occupancy is derived from stones)
    const bd = g.areaDefs.find((a) => a.id === 'board'); if (bd) { bd.shape = 'grid'; bd.rows = SIZE; bd.cols = SIZE; }
    g.shared.board = { id: 'board', items: [] };
    g.flow.actor = 0; g.turn.active = 0;
    // first player = black (seat 0); second = white (seat 1) — owner of a stone encodes its colour
    return g;
  },
  view(g, viewer): GameView {
    const emptyCells: CellView[] = [];
    const stones = placedSlot(g);
    const pieces: { uid: number; name: string; kind: string; color: string; glyph: string; x: number; y: number }[] = [];
    for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
      const slot = cellSlot(r, c);
      const occ = stones.get(slot);
      emptyCells.push({ uid: cellUid(slot), slot, row: r, col: c, ...(occ !== undefined ? { occupied: 10000 + slot } : {}) });
      if (occ !== undefined) {
        const e = entity(g, occ)!;
        pieces.push({ uid: 10000 + slot, name: e.owner === BLACK ? '●' : '○', kind: 'piece', color: e.owner === BLACK ? 'black' : 'white', glyph: e.owner === BLACK ? '●' : '○', x: (c + 0.5) / SIZE, y: (r + 0.5) / SIZE });
      }
    }
    const actor = g.flow.actor ?? 0;
    const isTurn = viewer !== null && viewer === actor && !g.over;
    const legal = isTurn ? emptyCells.filter((c) => c.occupied === undefined).map((c) => c.uid) : [];
    const seats = g.players.map((p) => ({
      seat: p.id, name: p.name, alive: true, status: [p.id === BLACK ? '黑' : '白'],
      handCount: 0, hand: [],
    }));
    // seat names reflect colour; count stones per player as status
    return {
      game: 'gomoku', title: '五子棋', you: viewer ?? -1, seats,
      table: pieces as never,
      cells: emptyCells,
      chips: [`黑 ${stones.size ? [...stones.values()].filter((id) => entity(g, id)!.owner === BLACK).length : 0} 手`, `白 ${[...stones.values()].filter((id) => entity(g, id)!.owner === WHITE).length} 手`, `轮到 ${actor === BLACK ? '黑' : '白'}`],
      turn: { actor: g.over ? null : g.flow.actor ?? null, step: 'place', round: 1 },
      prompt: isTurn ? { yours: true, text: '点击一个空位落子', actions: [{ type: 'place', label: '落子', target: { kind: 'slot', targets: legal } }] } : null,
      over: g.over ? { winner: g.over.winner as never, text: g.over.winner === 'draw' ? '平局' : '' } : null,
    };
  },
  intent(g, msg, seat) {
    if (g.over) return 'game over';
    if (g.flow.actor !== seat) return 'not your turn';
    if (msg.type !== 'place') return 'unknown';
    // the target is a CELL (empty slot) — resolve uid (or explicit slot) to a board slot
    let slot = -1;
    if (msg.target !== undefined) slot = Number(msg.target) - 1;
    else if (msg.slot !== undefined) slot = Number(msg.slot);
    else if (msg.row !== undefined && msg.col !== undefined) slot = Number(msg.row) * SIZE + Number(msg.col);
    if (!Number.isInteger(slot) || slot < 0 || slot >= SIZE * SIZE) return 'bad cell';
    const r = Math.floor(slot / SIZE), c = slot % SIZE;
    if (stoneAt(g, r, c)) return 'occupied';
    const id = g.counters.nextId++;
    g.entities.set(id, {
      id, def: 'stone', name: seat === BLACK ? '黑' : '白', owner: seat, area: 'board', slot,
      stats: {}, tags: new Set(), data: { kind: 'piece' }, damage: 0,
    });
    area(g, 0, 'board').items.push(id);
    g.vars.last = slot;
    if (fiveInRow(g, r, c, seat)) { g.over = { winner: seat }; return undefined; }
    if (board(g).length >= SIZE * SIZE) { g.over = { winner: 'draw' }; return undefined; }
    g.flow.actor = seat === 0 ? 1 : 0; g.turn.active = g.flow.actor;
    return undefined;
  },
};
registerGame(gomoku);
