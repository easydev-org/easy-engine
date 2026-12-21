// Game 14 — Xiangqi / Chinese Chess (中国象棋). 9×10 board; Red (seat 0, bottom) moves first.
// Pieces: K general, A advisor, E elephant, H horse, R chariot, C cannon, P soldier.
// Rules: palace confinement for K/A, elephant can't cross the river and is eye-blocked, horse is
// leg-blocked, chariot slides, cannon captures by jumping exactly one screen, soldier moves forward and
// (after crossing the river) sideways, flying-general rule. A move may not leave your general in check;
// no legal move loses (stalemate is a loss in xiangqi).
//
// State in g.box = { p: number[90], actor, over, sel } where p[slot] = 0 empty, or signed piece code:
// + = Red (seat 0), - = Black (seat 1); abs 1 K, 2 A, 3 E, 4 H, 5 R, 6 C, 7 P.
// Interaction: prompt step 1 = select one of your pieces (select action, choices = piece uids);
// then prompt step 2 = target a legal destination cell (slot target; empty or enemy-occupied).
import type { GameState } from '../core.js';
import { registerGame, type GameModule, type GameView, type CellView } from './module.js';
import { buildGame } from './lib.js';

export const ROWS = 10, COLS = 9, NN = 90;
export const K = 1, A = 2, E = 3, H = 4, R = 5, C = 6, P = 7;
export const GLYPH: Record<number, [string, string]> = {
  1: ['帅', '将'], 2: ['仕', '士'], 3: ['相', '象'], 4: ['马', '马'], 5: ['车', '车'], 6: ['炮', '砲'], 7: ['兵', '卒'],
};
interface Box { p: number[]; actor: number; over: number | 'draw' | null; sel: number; halfmove: number }
const boxOf = (g: GameState) => g.box as Box;
const sideOf = (pc: number) => (pc > 0 ? 0 : 1); // 0 red, 1 black
const on = (p: number[], r: number, c: number) => (r < 0 || r >= ROWS || c < 0 || c >= COLS ? 0 : p[r * COLS + c]!);
const inPalace = (side: number, r: number, c: number) => c >= 3 && c <= 5 && (side === 0 ? r >= 7 && r <= 9 : r >= 0 && r <= 2);

/** Is (tr,tc) attacked by side `by` on board p? (used for check / flying-general detection) */
export function attacked(p: number[], tr: number, tc: number, by: number): boolean {
  const s = by === 0 ? 1 : -1;
  // chariot / cannon / general along the 4 rays, and horse / pawn / advisor / elephant by direct lookup
  for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
    let rr = tr + dr, cc = tc + dc, blockers = 0;
    while (rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS) {
      const pc = on(p, rr, cc);
      if (pc !== 0) {
        if (blockers === 0) {
          const kind = Math.abs(pc); const owner = sideOf(pc);
          if (owner === by) {
            if (kind === R) return true;
            if (kind === K) {
              // adjacent general in palace OR flying general along the file with no blockers
              const dist = Math.abs(rr - tr) + Math.abs(cc - tc);
              if (dist === 1 && inPalace(by, tr, tc)) return true;
              if (dc === 0 && sameFileGenerals(p, tr, tc, rr, cc)) return true;
            }
            if (kind === C && blockers === 0) { /* cannon needs exactly one screen to capture; handled below */ }
          }
          blockers = 1;
          if (Math.abs(pc) === C) { /* this piece is the screen for a cannon behind it */ }
        } else if (blockers === 1) {
          if (sideOf(pc) === by && Math.abs(pc) === C) return true;
          blockers = 2; // any further piece blocks the ray for rook/cannon
          break;
        }
      }
      rr += dr; cc += dc;
    }
  }
  // horses: a horse at (hr,hc) attacks (tr,tc) if it is a (2,1) knight and its leg is not blocked
  for (const [dr, dc] of [[-2, -1], [-2, 1], [2, -1], [2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2]] as const) {
    const hr = tr + dr, hc = tc + dc;
    const pc = on(p, hr, hc);
    if (pc !== 0 && sideOf(pc) === by && Math.abs(pc) === H) {
      const lr = hr + (Math.abs(dr) === 2 ? -Math.sign(dr) : 0), lc = hc + (Math.abs(dc) === 2 ? -Math.sign(dc) : 0);
      if (on(p, lr, lc) === 0) return true;
    }
  }
  // pawns (soldier attacks forward and sideways across the river)
  const fwd = by === 0 ? -1 : 1;
  for (const [dr, dc] of [[fwd, 0], [0, -1], [0, 1]] as const) {
    const rr = tr + dr, cc = tc + dc; const pc = on(p, rr, cc);
    if (pc !== 0 && sideOf(pc) === by && Math.abs(pc) === P) {
      // sideways only after crossing the river
      const crossed = by === 0 ? rr <= 4 : rr >= 5;
      if (dc === 0 || crossed) return true;
    }
  }
  // advisors diagonal 1, elephants diagonal 2 (not crossing river)
  for (const [dr, dc] of [[-1, -1], [-1, 1], [1, -1], [1, 1]] as const) {
    const rr = tr + dr, cc = tc + dc; const pc = on(p, rr, cc);
    if (pc !== 0 && sideOf(pc) === by && Math.abs(pc) === A && inPalace(by, rr, cc)) return true;
  }
  for (const [dr, dc] of [[-2, -2], [-2, 2], [2, -2], [2, 2]] as const) {
    const rr = tr + dr, cc = tc + dc; const pc = on(p, rr, cc);
    if (pc !== 0 && sideOf(pc) === by && Math.abs(pc) === E) {
      const er = rr + dr / 2, ec = cc + dc / 2;
      const sideOk = by === 0 ? rr >= 5 : rr <= 4;
      if (sideOk && on(p, er, ec) === 0) return true;
    }
  }
  return false;
}
function sameFileGenerals(p: number[], r1: number, c1: number, r2: number, c2: number): boolean {
  if (c1 !== c2) return false;
  const lo = Math.min(r1, r2), hi = Math.max(r1, r2);
  for (let r = lo + 1; r < hi; r++) if (on(p, r, c1) !== 0) return false;
  return true;
}
/** Pseudo-legal moves (dest slots) for the piece at slot, ignoring self-check. */
function pseudoMoves(p: number[], slot: number): number[] {
  const pc = p[slot]!; if (pc === 0) return [];
  const side = sideOf(pc), kind = Math.abs(pc);
  const r = Math.floor(slot / COLS), c = slot % COLS;
  const out: number[] = [];
  const push = (rr: number, cc: number) => {
    if (rr < 0 || rr >= ROWS || cc < 0 || cc >= COLS) return false;
    const t = on(p, rr, cc);
    if (t === 0 || sideOf(t) !== side) { out.push(rr * COLS + cc); return t === 0; }
    return false;
  };
  if (kind === K) {
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
      const rr = r + dr, cc = c + dc;
      if (inPalace(side, rr, cc)) push(rr, cc);
    }
    // flying general: capture the opposing general directly if the file is open
    const fwd = side === 0 ? -1 : 1; let rr = r + fwd;
    while (rr >= 0 && rr < ROWS) { const t = on(p, rr, c); if (t !== 0) { if (sideOf(t) !== side && Math.abs(t) === K) out.push(rr * COLS + c); break; } rr += fwd; }
  } else if (kind === A) {
    for (const [dr, dc] of [[-1, -1], [-1, 1], [1, -1], [1, 1]] as const) { const rr = r + dr, cc = c + dc; if (inPalace(side, rr, cc)) push(rr, cc); }
  } else if (kind === E) {
    for (const [dr, dc] of [[-2, -2], [-2, 2], [2, -2], [2, 2]] as const) {
      const rr = r + dr, cc = c + dc;
      if (rr < 0 || rr >= ROWS || cc < 0 || cc >= COLS) continue;
      if (side === 0 ? rr < 5 : rr > 4) continue; // may not cross the river
      if (on(p, r + dr / 2, c + dc / 2) !== 0) continue; // eye blocked
      push(rr, cc);
    }
  } else if (kind === H) {
    for (const [dr, dc] of [[-2, -1], [-2, 1], [2, -1], [2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2]] as const) {
      const rr = r + dr, cc = c + dc;
      const lr = r + (Math.abs(dr) === 2 ? dr / 2 : 0), lc = c + (Math.abs(dc) === 2 ? dc / 2 : 0);
      if (on(p, lr, lc) !== 0) continue; // leg blocked
      push(rr, cc);
    }
  } else if (kind === R) {
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
      let rr = r + dr, cc = c + dc;
      while (rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS) {
        const t = on(p, rr, cc);
        if (t === 0) { out.push(rr * COLS + cc); }
        else { if (sideOf(t) !== side) out.push(rr * COLS + cc); break; }
        rr += dr; cc += dc;
      }
    }
  } else if (kind === C) {
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
      let rr = r + dr, cc = c + dc, jumped = false;
      while (rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS) {
        const t = on(p, rr, cc);
        if (!jumped) { if (t === 0) out.push(rr * COLS + cc); else jumped = true; }
        else if (t !== 0) { if (sideOf(t) !== side) out.push(rr * COLS + cc); break; }
        rr += dr; cc += dc;
      }
    }
  } else if (kind === P) {
    const fwd = side === 0 ? -1 : 1;
    push(r + fwd, c);
    const crossed = side === 0 ? r <= 4 : r >= 5;
    if (crossed) { push(r, c - 1); push(r, c + 1); }
  }
  return out;
}
function findKing(p: number[], side: number): number {
  const k = side === 0 ? K : -K;
  for (let i = 0; i < NN; i++) if (p[i] === k) return i;
  return -1;
}
function inCheck(p: number[], side: number): boolean {
  const ks = findKing(p, side); if (ks < 0) return true;
  return attacked(p, Math.floor(ks / COLS), ks % COLS, 1 - side);
}
/** Legal destination slots for the piece at `slot` (self-check filtered). */
export function legalMoves(p: number[], slot: number): number[] {
  const pc = p[slot]!; if (pc === 0) return [];
  const side = sideOf(pc);
  return pseudoMoves(p, slot).filter((d) => {
    const q = p.slice(); q[slot] = 0; q[d] = pc;
    return !inCheck(q, side);
  });
}
export function allLegalMoves(p: number[], side: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < NN; i++) { const pc = p[i]!; if (pc !== 0 && sideOf(pc) === side) out.push(...legalMoves(p, i)); }
  return out;
}
function initialBoard(): number[] {
  const p = new Array(NN).fill(0);
  const back = [R, H, E, A, K, A, E, H, R];
  for (let c = 0; c < COLS; c++) { p[0 * COLS + c] = -back[c]!; p[9 * COLS + c] = back[c]!; }
  p[2 * COLS + 1] = -C; p[2 * COLS + 7] = -C; p[7 * COLS + 1] = C; p[7 * COLS + 7] = C;
  for (const c of [0, 2, 4, 6, 8]) { p[3 * COLS + c] = -P; p[6 * COLS + c] = P; }
  return p;
}

export const xiangqi: GameModule = {
  id: 'xiangqi', title: '中国象棋', minSeats: 2, maxSeats: 2,
  create(seed, seats = 2) {
    const g = buildGame({ seed, seats, cards: {}, areas: [{ id: 'hero', inPlay: false }, { id: 'deck', order: 'top' }, { id: 'hand', order: 'end' }, { id: 'discard', order: 'end' }], shared: [], heroStats: () => ({}), phases: ['play'] });
    g.box = { p: initialBoard(), actor: 0, over: null, sel: -1, halfmove: 0 } as never;
    g.flow.actor = 0; g.turn.active = 0;
    return g;
  },
  view(g, viewer): GameView {
    const B = boxOf(g);
    const sel = B.sel;
    const own: number[] = []; const dests: number[] = [];
    if (!B.over && viewer !== null && viewer === B.actor) {
      if (sel < 0) {
        for (let s = 0; s < NN; s++) { const pc = B.p[s]!; if (pc !== 0 && sideOf(pc) === B.actor && legalMoves(B.p, s).length) own.push(10000 + s); }
      } else {
        for (const d of legalMoves(B.p, sel)) dests.push(d + 1);
      }
    }
    const cells: CellView[] = [];
    const pieces: { uid: number; name: string; kind: string; color: string; glyph: string; x: number; y: number; slot: number; selected?: boolean }[] = [];
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const slot = r * COLS + c; const pc = B.p[slot]!;
      cells.push({ uid: slot + 1, slot, row: r, col: c, ...(pc !== 0 ? { occupied: 10000 + slot } : {}) });
      if (pc !== 0) {
        const side = sideOf(pc); const gph = GLYPH[Math.abs(pc)]![side]!;
        pieces.push({ uid: 10000 + slot, name: gph, kind: 'piece', color: side === 0 ? 'red' : 'black', glyph: gph, x: (c + 0.5) / COLS, y: (r + 0.5) / ROWS, slot, ...(slot === sel ? { selected: true } : {}) });
      }
    }
    const isTurn = !B.over && viewer !== null && viewer === B.actor;
    const selSlot = sel >= 0 ? sel : -1;
    let prompt: GameView['prompt'] = null;
    if (isTurn) {
      if (sel < 0) prompt = { yours: true, text: '选择要走的棋子', actions: [{ type: 'select', label: '选择棋子', select: { from: 'table', min: 1, max: 1 }, choices: own }] };
      else prompt = { yours: true, text: `已选 ${Math.floor(selSlot / COLS)},${selSlot % COLS} — 点击目标位置`, actions: [{ type: 'move', label: '走子', target: { kind: 'slot', targets: dests } }, { type: 'cancel', label: '取消' }] };
    }
    const inChk = !B.over && inCheck(B.p, B.actor);
    return {
      game: 'xiangqi', title: '中国象棋', you: viewer ?? -1,
      seats: g.players.map((p) => ({ seat: p.id, name: p.name, alive: true, status: [p.id === 0 ? '红' : '黑', ...(inChk && B.actor === p.id ? ['将军!'] : [])], handCount: 0, hand: [] })),
      table: pieces as never, cells,
      chips: [B.over ? '结束' : `轮到 ${B.actor === 0 ? '红方（下）' : '黑方（上）'}`, ...(inChk ? ['将军'] : [])],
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
      if (!legalMoves(B.p, slot).length) return 'no legal moves';
      B.sel = slot; return undefined;
    }
    if (msg.type === 'cancel') { B.sel = -1; return undefined; }
    if (msg.type === 'move') {
      // accept from either the selected piece or an explicit source (uid = piece uid or cell uid)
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
      if (!legalMoves(B.p, from).includes(to)) return 'illegal move';
      const captured = B.p[to]!;
      B.p[to] = pc; B.p[from] = 0; B.sel = -1;
      // if the general was captured (should not happen under legal-move filtering) end immediately
      if (captured !== 0 && Math.abs(captured) === K) { B.over = seat; g.over = { winner: seat }; return undefined; }
      const opp = 1 - seat;
      if (!allLegalMoves(B.p, opp).length) { B.over = seat; g.over = { winner: seat }; return undefined; } // checkmate or stalemate
      // 60-move (120 plies) no-capture rule: a draw, so endless shuffling terminates
      B.halfmove = captured !== 0 ? 0 : (B.halfmove ?? 0) + 1;
      if (B.halfmove >= 120) { B.over = 'draw'; g.over = { winner: 'draw' }; return undefined; }
      B.actor = opp; g.flow.actor = opp; g.turn.active = opp;
      return undefined;
    }
    return 'unknown';
  },
};
registerGame(xiangqi);
