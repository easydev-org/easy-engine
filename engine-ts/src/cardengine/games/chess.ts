// Game 15 — Chess / International Chess (国际象棋). 8×8; White (seat 0) moves first.
// Pieces: P pawn, N knight, B bishop, R rook, Q queen, K king. Rules: legal move generation per piece,
// castling (king+rook unmoved, path clear, not through/into check), en passant, pawn promotion (auto-queen),
// check, checkmate, stalemate (draw), insufficient material draw (K vs K).
//
// State in g.box = { p: number[64], actor, over, sel, ep: number(-1), rights: number } where p[slot] = 0 empty
// or signed piece: + white (seat 0), - black (seat 1); |code| 1 P, 2 N, 3 B, 4 R, 5 Q, 6 K.
// rights bits: 1 white O-O, 2 white O-O-O, 4 black O-O, 8 black O-O-O.
// Interaction: step 1 select a piece (select action, choices = piece uids 10000+slot);
// step 2 target a legal destination cell (slot target, uid = slot+1).
import type { GameState } from '../core.js';
import { registerGame, type GameModule, type GameView, type CellView } from './module.js';
import { buildGame } from './lib.js';

export const ROWS = 8, COLS = 8, NN = 64;
export const P = 1, N = 2, B = 3, R = 4, Q = 5, K = 6;
export const GLYPH: Record<number, [string, string]> = {
  1: ['♙', '♟'], 2: ['♘', '♞'], 3: ['♗', '♝'], 4: ['♖', '♜'], 5: ['♕', '♛'], 6: ['♔', '♚'],
};
interface Box { p: number[]; actor: number; over: number | 'draw' | null; sel: number; ep: number; rights: number; halfmove: number }
const boxOf = (g: GameState) => g.box as Box;
const sideOf = (pc: number) => (pc > 0 ? 0 : 1); // 0 white, 1 black
const on = (p: number[], r: number, c: number) => (r < 0 || r >= ROWS || c < 0 || c >= COLS ? 0 : p[r * COLS + c]!);

const KNIGHT = [[-2, -1], [-2, 1], [2, -1], [2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2]] as const;
const KDIRS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]] as const;
const BDIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]] as const;
const RDIR = [[-1, 0], [1, 0], [0, -1], [0, 1]] as const;

/** Is (tr,tc) attacked by side `by`? */
export function attacked(p: number[], tr: number, tc: number, by: number): boolean {
  const s = by === 0 ? 1 : -1;
  // pawns: white pawns attack diagonally upward (row-1), black downward (row+1)
  const pr = by === 0 ? tr + 1 : tr - 1;
  for (const dc of [-1, 1]) { if (on(p, pr, tc + dc) === s * P) return true; }
  for (const [dr, dc] of KNIGHT) if (on(p, tr + dr, tc + dc) === s * N) return true;
  for (const [dr, dc] of KDIRS) if (on(p, tr + dr, tc + dc) === s * K) return true;
  for (const [dr, dc] of BDIAG) {
    let rr = tr + dr, cc = tc + dc;
    while (rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS) {
      const pc = on(p, rr, cc);
      if (pc !== 0) { if (pc === s * B || pc === s * Q) return true; break; }
      rr += dr; cc += dc;
    }
  }
  for (const [dr, dc] of RDIR) {
    let rr = tr + dr, cc = tc + dc;
    while (rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS) {
      const pc = on(p, rr, cc);
      if (pc !== 0) { if (pc === s * R || pc === s * Q) return true; break; }
      rr += dr; cc += dc;
    }
  }
  return false;
}
function findKing(p: number[], side: number): number {
  const k = side === 0 ? K : -K;
  for (let i = 0; i < NN; i++) if (p[i] === k) return i;
  return -1;
}
export function inCheck(p: number[], side: number): boolean {
  const ks = findKing(p, side); if (ks < 0) return true;
  return attacked(p, Math.floor(ks / COLS), ks % COLS, 1 - side);
}

/** Pseudo-legal moves for the piece at slot: [{ to, promo?, castle? }]. */
function pseudoMoves(bx: Box, slot: number): { to: number; castle?: 'K' | 'Q' }[] {
  const p = bx.p; const pc = p[slot]!; if (pc === 0) return [];
  const side = sideOf(pc), kind = Math.abs(pc);
  const r = Math.floor(slot / COLS), c = slot % COLS;
  const out: { to: number; castle?: 'K' | 'Q' }[] = [];
  const canLand = (rr: number, cc: number) => { if (rr < 0 || rr >= ROWS || cc < 0 || cc >= COLS) return false; const t = on(p, rr, cc); return t === 0 || sideOf(t) !== side; };
  if (kind === P) {
    const dir = side === 0 ? -1 : 1; const startRow = side === 0 ? 6 : 1;
    if (on(p, r + dir, c) === 0) {
      out.push({ to: (r + dir) * COLS + c });
      if (r === startRow && on(p, r + 2 * dir, c) === 0) out.push({ to: (r + 2 * dir) * COLS + c });
    }
    for (const dc of [-1, 1]) {
      const rr = r + dir, cc = c + dc; if (rr < 0 || rr >= ROWS || cc < 0 || cc >= COLS) continue;
      const t = on(p, rr, cc);
      if (t !== 0 && sideOf(t) !== side) out.push({ to: rr * COLS + cc });
      // en passant: adjacent enemy pawn just double-stepped; B.ep is the skipped square
      if (t === 0 && bx.ep === rr * COLS + cc) {
        const adj = on(p, r, cc);
        if (adj === (side === 0 ? -P : P)) out.push({ to: rr * COLS + cc });
      }
    }
  } else if (kind === N) {
    for (const [dr, dc] of KNIGHT) if (canLand(r + dr, c + dc)) out.push({ to: (r + dr) * COLS + (c + dc) });
  } else if (kind === K) {
    for (const [dr, dc] of KDIRS) if (canLand(r + dr, c + dc)) out.push({ to: (r + dr) * COLS + (c + dc) });
    // castling
    const home = side === 0 ? 7 : 0;
    if (r === home && c === 4 && !attacked(p, r, 4, 1 - side)) {
      const kBit = side === 0 ? 1 : 4, qBit = side === 0 ? 2 : 8;
      const rook = side === 0 ? R : -R;
      if ((bx.rights & kBit) && on(p, home, 5) === 0 && on(p, home, 6) === 0 && on(p, home, 7) === rook
        && !attacked(p, home, 5, 1 - side) && !attacked(p, home, 6, 1 - side)) out.push({ to: home * COLS + 6, castle: 'K' });
      if ((bx.rights & qBit) && on(p, home, 3) === 0 && on(p, home, 2) === 0 && on(p, home, 1) === 0 && on(p, home, 0) === rook
        && !attacked(p, home, 3, 1 - side) && !attacked(p, home, 2, 1 - side)) out.push({ to: home * COLS + 2, castle: 'Q' });
    }
  } else {
    const dirs = kind === B ? BDIAG : kind === R ? RDIR : [...BDIAG, ...RDIR];
    for (const [dr, dc] of dirs) {
      let rr = r + dr, cc = c + dc;
      while (rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS) {
        const t = on(p, rr, cc);
        if (t === 0) out.push({ to: rr * COLS + cc });
        else { if (sideOf(t) !== side) out.push({ to: rr * COLS + cc }); break; }
        rr += dr; cc += dc;
      }
    }
  }
  return out;
}
/** Apply a pseudo move to a copy of the board; returns the new board and whether it was an en-passant capture. */
function applyMove(B: Box, from: number, to: number, castle?: 'K' | 'Q'): number[] {
  const p = B.p.slice(); const pc = p[from]!; const side = sideOf(pc); const kind = Math.abs(pc);
  const r = Math.floor(from / COLS), c = from % COLS, tr = Math.floor(to / COLS), tc = to % COLS;
  p[from] = 0;
  if (kind === P && c !== tc && p[to] === 0) {
    // en passant capture: remove the pawn beside the destination
    p[r * COLS + tc] = 0;
  }
  if (kind === K && castle) {
    const home = side === 0 ? 7 : 0;
    if (castle === 'K') { p[home * COLS + 5] = p[home * COLS + 7]!; p[home * COLS + 7] = 0; }
    else { p[home * COLS + 3] = p[home * COLS + 0]!; p[home * COLS + 0] = 0; }
  }
  // promotion: pawn reaching the last rank becomes a queen
  let placed = pc;
  if (kind === P && (tr === 0 || tr === 7)) placed = side === 0 ? Q : -Q;
  p[to] = placed;
  return p;
}
export function legalMoves(B: Box, slot: number): number[] {
  const pc = B.p[slot]!; if (pc === 0) return [];
  const side = sideOf(pc);
  const out: number[] = [];
  for (const m of pseudoMoves(B, slot)) {
    const q = applyMove(B, slot, m.to, m.castle);
    if (!inCheck(q, side)) out.push(m.to);
  }
  return out;
}
export function allLegalMoves(B: Box, side: number): number[] {
  const out: number[] = []; const b2 = { ...B };
  for (let i = 0; i < NN; i++) { const pc = B.p[i]!; if (pc !== 0 && sideOf(pc) === side) out.push(...legalMoves(b2, i)); }
  return out;
}
function insufficientMaterial(p: number[]): boolean {
  let minor = 0;
  for (const pc of p) { if (pc === 0 || Math.abs(pc) === K) continue; if (Math.abs(pc) === N || Math.abs(pc) === B) minor++; else return false; }
  return minor <= 1;
}
function initialBoard(): number[] {
  const p = new Array(NN).fill(0);
  const back = [R, N, B, Q, K, B, N, R];
  for (let c = 0; c < COLS; c++) { p[0 * COLS + c] = -back[c]!; p[7 * COLS + c] = back[c]!; p[1 * COLS + c] = -P; p[6 * COLS + c] = P; }
  return p;
}

export const chess: GameModule = {
  id: 'chess', title: '国际象棋', minSeats: 2, maxSeats: 2,
  create(seed, seats = 2) {
    const g = buildGame({ seed, seats, cards: {}, areas: [{ id: 'hero', inPlay: false }, { id: 'deck', order: 'top' }, { id: 'hand', order: 'end' }, { id: 'discard', order: 'end' }], shared: [], heroStats: () => ({}), phases: ['play'] });
    g.box = { p: initialBoard(), actor: 0, over: null, sel: -1, ep: -1, rights: 15, halfmove: 0 } as never;
    g.flow.actor = 0; g.turn.active = 0;
    return g;
  },
  view(g, viewer): GameView {
    const B = boxOf(g);
    const sel = B.sel;
    const own: number[] = []; const dests: number[] = [];
    if (!B.over && viewer !== null && viewer === B.actor) {
      if (sel < 0) {
        for (let s = 0; s < NN; s++) { const pc = B.p[s]!; if (pc !== 0 && sideOf(pc) === B.actor && legalMoves(B, s).length) own.push(10000 + s); }
      } else for (const d of legalMoves(B, sel)) dests.push(d + 1);
    }
    const cells: CellView[] = [];
    const pieces: { uid: number; name: string; kind: string; color: string; glyph: string; x: number; y: number; slot: number }[] = [];
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const slot = r * COLS + c; const pc = B.p[slot]!;
      const dark = (r + c) % 2 === 1;
      cells.push({ uid: slot + 1, slot, row: r, col: c, ...(pc !== 0 ? { occupied: 10000 + slot } : {}), hint: dark ? 'dark' : 'light' });
      if (pc !== 0) {
        const side = sideOf(pc); const gph = GLYPH[Math.abs(pc)]![side]!;
        pieces.push({ uid: 10000 + slot, name: gph, kind: 'piece', color: side === 0 ? 'white' : 'black', glyph: gph, x: (c + 0.5) / COLS, y: (r + 0.5) / ROWS, slot });
      }
    }
    const isTurn = !B.over && viewer !== null && viewer === B.actor;
    const inChk = !B.over && inCheck(B.p, B.actor);
    let prompt: GameView['prompt'] = null;
    if (isTurn) {
      if (sel < 0) prompt = { yours: true, text: '选择要走的棋子', actions: [{ type: 'select', label: '选择棋子', select: { from: 'table', min: 1, max: 1 }, choices: own }] };
      else prompt = { yours: true, text: '点击目标格', actions: [{ type: 'move', label: '走子', target: { kind: 'slot', targets: dests } }, { type: 'cancel', label: '取消' }] };
    }
    return {
      game: 'chess', title: '国际象棋', you: viewer ?? -1,
      seats: g.players.map((p) => ({ seat: p.id, name: p.name, alive: true, status: [p.id === 0 ? '白 ♔' : '黑 ♚', ...(inChk && B.actor === p.id ? ['将军!'] : [])], handCount: 0, hand: [] })),
      table: pieces as never, cells,
      chips: [B.over ? '结束' : `轮到 ${B.actor === 0 ? '白方' : '黑方'}`, ...(inChk ? ['将军'] : [])],
      turn: { actor: B.over ? null : B.actor, step: sel < 0 ? 'select' : 'move', round: 1 },
      prompt,
      over: B.over !== null ? { winner: B.over as never, text: B.over === 'draw' ? '平局' : '' } : null,
    };
  },
  intent(g, msg, seat) {
    const B = boxOf(g);
    if (B.over !== null) return 'game over';
    if (B.actor !== seat) return 'not your turn';
    if (msg.type === 'select') {
      // choice uids are 10000+slot; accept an explicit slot/row+col too
      let slot = -1;
      const dec = (v: unknown) => { const u = Number(v); return u >= 10000 ? u - 10000 : u - 1; };
      if (msg.target !== undefined) slot = dec(msg.target);
      else if (Array.isArray(msg.uids) && msg.uids.length) slot = dec(msg.uids[0]);
      else if (msg.uid !== undefined) slot = dec(msg.uid);
      else if (msg.slot !== undefined) slot = Number(msg.slot);
      else if (msg.row !== undefined && msg.col !== undefined) slot = Number(msg.row) * COLS + Number(msg.col);
      if (!Number.isInteger(slot) || slot < 0 || slot >= NN) return 'bad piece';
      const pc = B.p[slot]!;
      if (pc === 0 || sideOf(pc) !== seat) return 'not your piece';
      if (!legalMoves(B, slot).length) return 'no legal moves';
      B.sel = slot; return undefined;
    }
    if (msg.type === 'cancel') { B.sel = -1; return undefined; }
    if (msg.type === 'move') {
      let from = B.sel;
      if (msg.uid !== undefined) { const u = Number(msg.uid); from = u >= 10000 ? u - 10000 : u - 1; }
      else if (msg.from !== undefined) { const u = Number(msg.from); from = u >= 10000 ? u - 10000 : u - 1; }
      let to = -1;
      if (msg.target !== undefined) { const t = Number(msg.target); to = t >= 10000 ? t - 10000 : t - 1; }
      else if (msg.slot !== undefined) to = Number(msg.slot);
      else if (msg.row !== undefined && msg.col !== undefined) to = Number(msg.row) * COLS + Number(msg.col);
      if (from < 0 || from >= NN) return 'no piece selected';
      if (!Number.isInteger(to) || to < 0 || to >= NN) return 'bad target';
      const pc = B.p[from]!;
      if (pc === 0 || sideOf(pc) !== seat) return 'not your piece';
      const move = pseudoMoves(B, from).find((m) => m.to === to);
      if (!move) return 'illegal move';
      const q = applyMove(B, from, to, move.castle);
      if (inCheck(q, seat)) return 'leaves king in check';
      const kind = Math.abs(pc);
      // update castling rights
      if (kind === K) B.rights &= ~(seat === 0 ? 3 : 12);
      if (from === (seat === 0 ? 63 : 7) || to === (seat === 0 ? 63 : 7)) B.rights &= ~(seat === 0 ? 1 : 4); // h1/h8 rook
      if (from === (seat === 0 ? 56 : 0) || to === (seat === 0 ? 56 : 0)) B.rights &= ~(seat === 0 ? 2 : 8); // a1/a8 rook
      // en passant target square (only after a double pawn push)
      const fr = Math.floor(from / COLS), fc = from % COLS, tr = Math.floor(to / COLS);
      B.ep = kind === P && Math.abs(tr - fr) === 2 ? (fr + tr) / 2 * COLS + fc : -1;
      const captured = B.p[to] !== 0 || (kind === P && fc !== to % COLS);
      B.halfmove = kind === P || captured ? 0 : B.halfmove + 1;
      B.p = q; B.sel = -1;
      const opp = 1 - seat;
      const anyMove = allLegalMoves(B, opp).length > 0;
      if (!anyMove) {
        if (inCheck(B.p, opp)) { B.over = seat; g.over = { winner: seat }; } // checkmate
        else { B.over = 'draw'; g.over = { winner: 'draw' }; } // stalemate
        return undefined;
      }
      if (B.halfmove >= 100 || insufficientMaterial(B.p)) { B.over = 'draw'; g.over = { winner: 'draw' }; return undefined; }
      B.actor = opp; g.flow.actor = opp; g.turn.active = opp;
      return undefined;
    }
    return 'unknown';
  },
};
registerGame(chess);
