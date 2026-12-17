// Game 13 — Connect Four (四子棋). 7×6; players alternate dropping a disc into a column (it falls to the
// lowest empty cell); first to connect 4 in a row (any direction) wins; full board → draw.
//
// Empty slots are NOT entities — view.cells exposes the 42 cells; the legal targets are the LANDING
// cell of each non-full column (slot target uid = slot+1); intent {type:'drop', target: cellUid}.
import type { GameState } from '../core.js';
import { registerGame, type GameModule, type GameView, type CellView } from './module.js';
import { buildGame } from './lib.js';

export const COLS = 7, ROWS = 6, NN = 42;
interface Box { b: number[]; actor: number; over: number | 'draw' | null; last: number }
const box = (g: GameState) => g.box as Box;
const at = (b: number[], r: number, c: number) => (r < 0 || r >= ROWS || c < 0 || c >= COLS ? -1 : b[r * COLS + c]!);
/** Row where a disc would land in column c, or -1 if the column is full. Row 0 = top, ROWS-1 = bottom. */
export function landingRow(b: number[], c: number): number {
  for (let r = ROWS - 1; r >= 0; r--) if (b[r * COLS + c] === 0) return r;
  return -1;
}
export function fourInRow(b: number[], r: number, c: number, me: number): boolean {
  const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]] as const;
  for (const [dr, dc] of dirs) {
    let n = 1;
    for (const s of [1, -1]) { let rr = r + dr * s, cc = c + dc * s; while (at(b, rr, cc) === me) { n++; rr += dr * s; cc += dc * s; } }
    if (n >= 4) return true;
  }
  return false;
}
export const connect4: GameModule = {
  id: 'connect4', title: '四子棋', minSeats: 2, maxSeats: 2,
  create(seed, seats = 2) {
    const g = buildGame({ seed, seats, cards: {}, areas: [{ id: 'hero', inPlay: false }, { id: 'deck', order: 'top' }, { id: 'hand', order: 'end' }, { id: 'discard', order: 'end' }], shared: [], heroStats: () => ({}), phases: ['play'] });
    g.box = { b: new Array(NN).fill(0), actor: 0, over: null, last: -1 } as never;
    g.flow.actor = 0; g.turn.active = 0;
    return g;
  },
  view(g, viewer): GameView {
    const B = box(g);
    const legal: number[] = [];
    for (let c = 0; c < COLS; c++) { const r = landingRow(B.b, c); if (r >= 0) legal.push(r * COLS + c + 1); }
    const cells: CellView[] = [];
    const pieces: { uid: number; name: string; kind: string; color: string; glyph: string; x: number; y: number; slot: number }[] = [];
    let a = 0, w = 0;
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const slot = r * COLS + c; const v = B.b[slot]!;
      if (v === 1) a++; else if (v === 2) w++;
      const isTarget = !B.over && viewer !== null && viewer === B.actor && legal.includes(slot + 1);
      cells.push({ uid: slot + 1, slot, row: r, col: c, ...(v ? { occupied: 10000 + slot } : {}), ...(isTarget ? { hint: 'drop' } : {}) });
      if (v) pieces.push({ uid: 10000 + slot, name: v === 1 ? '●' : '○', kind: 'piece', color: v === 1 ? 'black' : 'white', glyph: v === 1 ? '●' : '○', x: (c + 0.5) / COLS, y: (r + 0.5) / ROWS, slot });
    }
    const isTurn = B.over === null && viewer !== null && viewer === B.actor;
    return {
      game: 'connect4', title: '四子棋', you: viewer ?? -1,
      seats: g.players.map((p) => ({ seat: p.id, name: p.name, alive: true, status: [p.id === 0 ? '黑 ●' : '白 ○', p.id === 0 ? `${a}` : `${w}`], handCount: 0, hand: [] })),
      table: pieces as never, cells,
      chips: [`黑 ${a}`, `白 ${w}`, B.over ? '结束' : `轮到 ${B.actor === 0 ? '黑' : '白'}`],
      turn: { actor: B.over !== null ? null : B.actor, step: 'drop', round: 1 },
      prompt: isTurn ? { yours: true, text: '点击一列（落点）放入棋子', actions: [{ type: 'drop', label: '放入', target: { kind: 'slot', targets: legal } }] } : null,
      over: B.over !== null ? { winner: (B.over === 'draw' ? 'draw' : B.over) as never, text: B.over === 'draw' ? '平局' : '' } : null,
    };
  },
  intent(g, msg, seat) {
    const B = box(g);
    if (B.over !== null) return 'game over';
    if (B.actor !== seat) return 'not your turn';
    if (msg.type !== 'drop' && msg.type !== 'place') return 'unknown';
    let slot = -1;
    if (msg.target !== undefined) slot = Number(msg.target) - 1;
    else if (msg.slot !== undefined) slot = Number(msg.slot);
    else if (msg.col !== undefined) { const r = landingRow(B.b, Number(msg.col)); if (r >= 0) slot = r * COLS + Number(msg.col); }
    if (!Number.isInteger(slot) || slot < 0 || slot >= NN) return 'bad cell';
    const c = slot % COLS; const land = landingRow(B.b, c);
    if (land < 0) return 'column full';
    // accept a click anywhere in the column: the disc drops to the landing row
    slot = land * COLS + c;
    const r = land; const me = seat + 1;
    B.b[slot] = me; B.last = slot;
    if (fourInRow(B.b, r, c, me)) { B.over = seat; g.over = { winner: seat }; }
    else if (B.b.every((v) => v !== 0)) { B.over = 'draw'; g.over = { winner: 'draw' }; }
    else { B.actor = 1 - seat; g.flow.actor = B.actor; g.turn.active = B.actor; }
    return undefined;
  },
};
registerGame(connect4);
