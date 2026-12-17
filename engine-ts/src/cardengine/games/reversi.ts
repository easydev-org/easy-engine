// Game 12 — Reversi / Othello (黑白棋). 8×8; Black (seat 0) moves first. Place on a legal EMPTY cell so
// that at least one opponent disc is bracketed and flipped; if a player has no legal move they PASS;
// when neither player can move, the player with more discs wins.
//
// Board state: g.box = { b: number[], actor: number, over: number|'draw'|null } where b[slot] = 0 empty,
// 1 black (seat 0), 2 white (seat 1). Empty cells are NOT entities — the view emits 64 cell proxies;
// only legal empty cells are listed in prompt.target.targets (target = cell uid = slot+1).
import type { GameState } from '../core.js';
import { registerGame, type GameModule, type GameView, type CellView } from './module.js';
import { buildGame } from './lib.js';

export const N = 8, NN = 64;
export const DIRS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]] as const;
interface Box { b: number[]; actor: number; over: number | 'draw' | null }
const box = (g: GameState) => g.box as Box;
const at = (b: number[], r: number, c: number) => (r < 0 || r >= N || c < 0 || c >= N ? -1 : b[r * N + c]!);

/** Discs flipped by `me` playing (r,c), or [] if illegal. */
export function flips(b: number[], r: number, c: number, me: number): number[] {
  if (at(b, r, c) !== 0) return [];
  const opp = 3 - me;
  const out: number[] = [];
  for (const [dr, dc] of DIRS) {
    const line: number[] = [];
    let rr = r + dr, cc = c + dc;
    while (at(b, rr, cc) === opp) { line.push(rr * N + cc); rr += dr; cc += dc; }
    if (line.length && at(b, rr, cc) === me) out.push(...line);
  }
  return out;
}
export function legalMoves(b: number[], me: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < NN; i++) if (b[i] === 0 && flips(b, Math.floor(i / N), i % N, me).length) out.push(i);
  return out;
}
function counts(b: number[]): [number, number] {
  let a = 0, w = 0; for (const v of b) { if (v === 1) a++; else if (v === 2) w++; }
  return [a, w];
}

export const reversi: GameModule = {
  id: 'reversi', title: '黑白棋', minSeats: 2, maxSeats: 2,
  create(seed, seats = 2) {
    const g = buildGame({ seed, seats, cards: {}, areas: [{ id: 'hero', inPlay: false }, { id: 'deck', order: 'top' }, { id: 'hand', order: 'end' }, { id: 'discard', order: 'end' }], shared: [], heroStats: () => ({}), phases: ['play'] });
    const b = new Array(NN).fill(0);
    b[3 * N + 3] = 2; b[3 * N + 4] = 1; b[4 * N + 3] = 1; b[4 * N + 4] = 2;
    g.box = { b, actor: 0, over: null } as never;
    g.flow.actor = 0; g.turn.active = 0;
    return g;
  },
  view(g, viewer): GameView {
    const B = box(g);
    const legal = !B.over && viewer !== null && viewer === B.actor ? legalMoves(B.b, B.actor + 1) : [];
    const cells: CellView[] = [];
    const pieces: { uid: number; name: string; kind: string; color: string; glyph: string; x: number; y: number; slot: number }[] = [];
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const slot = r * N + c; const v = B.b[slot]!;
      cells.push({ uid: slot + 1, slot, row: r, col: c, ...(v ? { occupied: 10000 + slot } : {}) });
      if (v) pieces.push({ uid: 10000 + slot, name: v === 1 ? '●' : '○', kind: 'piece', color: v === 1 ? 'black' : 'white', glyph: v === 1 ? '●' : '○', x: (c + 0.5) / N, y: (r + 0.5) / N, slot });
    }
    const [bk, wt] = counts(B.b);
    const isTurn = !B.over && viewer !== null && viewer === B.actor;
    return {
      game: 'reversi', title: '黑白棋', you: viewer ?? -1,
      seats: g.players.map((p) => ({ seat: p.id, name: p.name, alive: true, status: [p.id === 0 ? '黑 ●' : '白 ○', p.id === 0 ? `${bk}` : `${wt}`], handCount: 0, hand: [] })),
      table: pieces as never, cells,
      chips: [`黑 ${bk}`, `白 ${wt}`, B.over ? '结束' : `轮到 ${B.actor === 0 ? '黑' : '白'}`],
      turn: { actor: B.over ? null : B.actor, step: 'place', round: 1 },
      prompt: isTurn ? { yours: true, text: '点击一个可落子的空位（会夹住并翻转对方棋子）', actions: [{ type: 'place', label: '落子', target: { kind: 'slot', targets: legal.map((s) => s + 1) } }] } : null,
      over: B.over !== null ? { winner: B.over as never, text: B.over === 'draw' ? '平局' : '' } : null,
    };
  },
  intent(g, msg, seat) {
    const B = box(g);
    if (B.over !== null) return 'game over';
    if (B.actor !== seat) return 'not your turn';
    if (msg.type !== 'place') return 'unknown';
    let slot = -1;
    if (msg.target !== undefined) slot = Number(msg.target) - 1;
    else if (msg.slot !== undefined) slot = Number(msg.slot);
    if (!Number.isInteger(slot) || slot < 0 || slot >= NN) return 'bad cell';
    const r = Math.floor(slot / N), c = slot % N; const me = seat + 1;
    if (at(B.b, r, c) !== 0) return 'occupied';
    const fl = flips(B.b, r, c, me);
    if (!fl.length) return 'illegal move';
    B.b[slot] = me; for (const s of fl) B.b[s] = me;
    // next player; if they have no legal move they pass (and if neither can move the game ends)
    const opp = 3 - me;
    if (legalMoves(B.b, opp).length) { B.actor = 1 - seat; }
    else if (legalMoves(B.b, me).length) { B.actor = seat; } // opponent passes -> same player again
    else {
      const [a, w] = counts(B.b);
      B.over = a === w ? 'draw' : (a > w ? 0 : 1);
      B.actor = seat;
    }
    g.flow.actor = B.actor; g.turn.active = B.actor;
    return undefined;
  },
};
registerGame(reversi);
