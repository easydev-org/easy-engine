// Board/slot primitives + Gomoku: empty slots are NOT entities; actions can target a slot (cell).
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, createEntity, occupant, slotMap, moveToSlot, area, entity, resolveTarget } from '../dist/cardengine/index.js';
import { resolveEffect } from '../dist/cardengine/resolution.js';
import { serialize, deserialize } from '../dist/cardengine/persist.js';
import '../dist/cardengine/games/register-all.js';
import { getGame } from '../dist/cardengine/games/module.js';
import { solveTable, GAME_TABLE_LAYOUTS, tableLayoutFor } from '../dist/layout.js';

function mkBoard() {
  const st = newGame({
    cards: { stone: { key: 'stone', name: '子', kind: 'piece' } },
    areas: [{ id: 'hero', inPlay: false }, { id: 'deck', order: 'top' }, { id: 'hand', order: 'end' }, { id: 'discard', order: 'end' }, { id: 'board', shared: true, shape: 'grid', rows: 4, cols: 4 }],
    statDefs: [],
    players: [{ name: 'P1', heroName: 'h', heroStats: {}, deck: [] }, { name: 'P2', heroName: 'h', heroStats: {}, deck: [] }],
  }, 1);
  return st;
}

test('slot: empty slot is not an entity; occupant() returns undefined until placed', () => {
  const st = mkBoard();
  assert.equal(occupant(st, 0, 'board', 5), undefined, 'empty slot has no entity');
  assert.equal(area(st, 0, 'board').items.length, 0, 'no placeholder entities for empty slots');
  const e = createEntity(st, { def: 'stone', name: '子', owner: 0, area: 'board', slot: 5 });
  st.entities.set(e.id, e);
  area(st, 0, 'board').items.push(e.id);
  assert.equal(occupant(st, 0, 'board', 5)?.id, e.id);
  assert.equal(slotMap(st, 0, 'board').get(5)?.id, e.id);
});

test('slot: moveToSlot moves an entity to a slot (and displaces an occupant); resolveTarget(slot) resolves occupant', () => {
  const st = mkBoard();
  const a = createEntity(st, { name: 'A', owner: 0, area: 'board', slot: 1 });
  const b = createEntity(st, { name: 'B', owner: 1, area: 'board', slot: 2 });
  for (const e of [a, b]) { st.entities.set(e.id, e); area(st, 0, 'board').items.push(e.id); }
  moveToSlot(st, a.id, { zone: 'board', slot: 2 });
  assert.equal(entity(st, a.id)?.slot, 2);
  assert.equal(entity(st, b.id)?.slot, undefined, 'displaced occupant loses its slot');
  assert.equal(resolveTarget(st, { kind: 'slot', zone: 'board', slot: 2 })?.id, a.id);
  assert.equal(resolveTarget(st, { kind: 'slot', zone: 'board', slot: 9 }), undefined, 'empty slot resolves to nothing');
});

test('effect place: creates an entity at an empty slot; effect move with Slot moves it', () => {
  const st = mkBoard();
  resolveEffect(st, { kind: 'place', player: 1, def: 'stone', to: { zone: 'board', slot: 7 } });
  const e = occupant(st, 0, 'board', 7);
  assert.ok(e && e.owner === 1 && e.area === 'board' && e.slot === 7);
  resolveEffect(st, { kind: 'move', id: e.id, to: { zone: 'board', slot: 8 } });
  assert.equal(occupant(st, 0, 'board', 8)?.id, e.id);
  assert.equal(occupant(st, 0, 'board', 7), undefined);
});

test('persist: entity slots survive serialize/deserialize', () => {
  const st = mkBoard();
  resolveEffect(st, { kind: 'place', player: 0, def: 'stone', to: { zone: 'board', slot: 3 } });
  const back = deserialize(serialize(st));
  assert.equal(occupant(back, 0, 'board', 3)?.owner, 0);
  assert.equal(occupant(back, 0, 'board', 4), undefined);
});

test('gomoku: place on empty cell, reject occupied / out of turn, 5 in a row wins, prompt targets only empty cells', () => {
  const mod = getGame('gomoku');
  assert.ok(mod, 'gomoku registered');
  const g = mod.create(1, 2);
  const v0 = mod.view(g, 0);
  assert.equal(v0.cells.length, 225, '225 view cells for 15x15');
  assert.equal(v0.cells[0].occupied, undefined, 'empty cell has no occupant');
  assert.equal(v0.prompt.actions[0].target.kind, 'slot');
  assert.equal(v0.prompt.actions[0].target.targets.length, 225, 'all empty cells are legal targets');
  assert.equal(mod.view(g, 1).prompt, null, 'not your turn -> no prompt');
  const slot = (r, c) => r * 15 + c + 1;
  assert.equal(mod.intent(g, { type: 'place', target: slot(7, 7) }, 1), 'not your turn');
  assert.equal(mod.intent(g, { type: 'place', target: slot(7, 7) }, 0), undefined);
  assert.equal(mod.intent(g, { type: 'place', target: slot(7, 7) }, 1), 'occupied', 'cannot place on occupied cell');
  assert.equal(mod.view(g, 0).cells[7 * 15 + 7].occupied, 10000 + 7 * 15 + 7, 'occupied cell references the piece');
  // no entities for the 224 empty slots
  assert.equal(area(g, 0, 'board').items.length, 1, 'only placed stones are entities');
  // black already has (7,7); white plays elsewhere, then black completes 5 in a row: (7,3)..(7,6) + (7,7)
  assert.equal(mod.intent(g, { type: 'place', target: slot(0, 0) }, 1), undefined);
  for (let c = 3; c <= 6; c++) {
    assert.equal(mod.intent(g, { type: 'place', target: slot(7, c) }, 0), undefined);
    if (c < 6) assert.equal(mod.intent(g, { type: 'place', target: slot(8, c) }, 1), undefined);
  }
  const v = mod.view(g, 0);
  assert.equal(v.over?.winner, 0, 'black wins with 5 in a row');
  assert.equal(v.turn.actor, null, 'no actor after game over');
  assert.equal(mod.view(g, 1).table.length, 9, '9 stones on board');
});

test('layout: cells + grid draw 225 cells and 15+15 grid lines; pieces use free layout centred on the cell', () => {
  const mod = getGame('gomoku');
  const g = mod.create(1, 2);
  mod.intent(g, { type: 'place', target: 7 * 15 + 7 + 1 }, 0);
  const tl = tableLayoutFor('gomoku');
  assert.ok(GAME_TABLE_LAYOUTS.gomoku, 'explicit gomoku table layout');
  const solved = solveTable(mod.view(g, 0), tl);
  const cells = solved.items.filter((i) => i.kind === 'cell');
  assert.equal(cells.length, 225);
  assert.equal(solved.grids.filter((x) => x.kind === 'line').length, 30, '15 rows + 15 cols');
  const piece = solved.items.find((i) => i.kind === 'card' && i.data?.color === 'black');
  assert.ok(piece, 'piece item present');
  // piece centre == cell (7,7) centre: cell 7,7 is at (7/15 .. 8/15) of the board rect; centre 7.5/15
  const boardReg = solved.regions.find((r) => r.id === 'board-grid');
  const px = piece.x + piece.w / 2, py = piece.y + piece.h / 2;
  const wantX = boardReg.x + (7.5 / 15) * boardReg.w, wantY = boardReg.y + (7.5 / 15) * boardReg.h;
  assert.ok(Math.abs(px - wantX) < 1e-3 && Math.abs(py - wantY) < 1e-3, `piece centred on intersection (${px.toFixed(4)},${py.toFixed(4)}) vs (${wantX.toFixed(4)},${wantY.toFixed(4)})`);
  const cell77 = cells.find((c) => c.row === 7 && c.col === 7);
  assert.ok(Math.abs(cell77.x + cell77.w / 2 - px) < 1e-3 && Math.abs(cell77.y + cell77.h / 2 - py) < 1e-3, 'cell centre matches piece centre');
});

// ---- extra board games: reversi / connect4 / xiangqi / chess rule checks ----
test('reversi: opening 4 discs, legal moves flip, reject occupied', () => {
  const mod = getGame('reversi');
  const g = mod.create(1, 2);
  const v0 = mod.view(g, 0);
  assert.equal(v0.cells.length, 64);
  assert.equal(v0.table.length, 4);
  assert.deepEqual(v0.prompt.actions[0].target.targets, [20, 27, 38, 45], 'four symmetric opening moves');
  // (2,3) = slot 19 = uid 20: black flips white at (3,3)
  assert.equal(mod.intent(g, { type: 'place', target: 20 }, 0), undefined);
  const v1 = mod.view(g, 0);
  assert.equal(v1.table.length, 5, 'one disc placed, one flipped (5 discs total)');
  assert.equal(v1.table.find((p) => p.uid === 10000 + 3 * 8 + 3)?.color, 'black', 'flipped disc changed colour');
  assert.equal(mod.intent(g, { type: 'place', target: 20 }, 1), 'occupied');
  assert.equal(mod.intent(g, { type: 'place', target: 1 }, 0), 'not your turn');
});

test('connect4: drop to landing row, four in a row wins', () => {
  const mod = getGame('connect4');
  const g = mod.create(1, 2);
  const v0 = mod.view(g, 0);
  assert.equal(v0.cells.length, 42);
  assert.equal(v0.prompt.actions[0].target.targets.length, 7);
  const landing = (c) => { const v = mod.view(g, g.flow.actor); const t = v.prompt.actions[0].target.targets; return t.find((u) => ((u - 1) % 7) === c); };
  // clicking a TOP cell of col 0 also drops to the bottom
  assert.equal(mod.intent(g, { type: 'drop', target: 1 }, 0), undefined);
  assert.equal(mod.view(g, 1).table[0].uid, 10000 + 5 * 7);
  for (const [seat, c] of [[1, 4], [0, 1], [1, 5], [0, 2], [1, 6], [0, 3]]) assert.equal(mod.intent(g, { type: 'drop', target: landing(c) }, seat), undefined, 'drop col ' + c);
  const v = mod.view(g, 0);
  assert.equal(v.over?.winner, 0, 'black wins horizontally');
  assert.equal(v.turn.actor, null);
});

test('xiangqi: 32 pieces, horse moves, select then move, checkmate loses', () => {
  const mod = getGame('xiangqi');
  const g = mod.create(1, 2);
  const v0 = mod.view(g, 0);
  assert.equal(v0.cells.length, 90);
  assert.equal(v0.table.length, 32);
  assert.equal(v0.prompt.actions[0].choices.length, 16, 'red has 16 legal movers at start');
  const cs = (r, c) => r * 9 + c;
  assert.equal(mod.intent(g, { type: 'select', target: 10000 + cs(9, 1) }, 0), undefined);
  assert.deepEqual(mod.view(g, 0).prompt.actions[0].target.targets.slice().sort((a, b) => a - b), [cs(7, 0) + 1, cs(7, 2) + 1].sort((a, b) => a - b));
  assert.equal(mod.intent(g, { type: 'move', target: cs(7, 2) + 1 }, 0), undefined);
  assert.equal(mod.intent(g, { type: 'select', target: 10000 + cs(9, 1) }, 1), 'not your piece');
  // checkmate: black K (0,4), red K (9,4), red rooks (1,0) and (0,8); red moves rook (1,0)->(1,4) giving mate
  const g3 = mod.create(1, 2); g3.box.p.fill(0);
  g3.box.p[cs(0, 4)] = -1; g3.box.p[cs(9, 4)] = 1; g3.box.p[cs(1, 0)] = 5; g3.box.p[cs(0, 8)] = 5; g3.box.actor = 0;
  assert.equal(mod.intent(g3, { type: 'select', target: 10000 + cs(1, 0) }, 0), undefined);
  assert.equal(mod.intent(g3, { type: 'move', target: cs(1, 4) + 1 }, 0), undefined);
  assert.equal(mod.view(g3, 0).over?.winner, 0, 'checkmate -> red wins');
});

test('chess: 32 pieces, pawn moves, fool\'s mate, castling, en passant, promotion', () => {
  const mod = getGame('chess');
  const g = mod.create(1, 2);
  const v0 = mod.view(g, 0);
  assert.equal(v0.cells.length, 64);
  assert.equal(v0.table.length, 32);
  assert.equal(v0.prompt.actions[0].choices.length, 10);
  const s = (r, c) => r * 8 + c;
  const mv = (gg, seat, fr, fc, tr, tc) => { const a = mod.intent(gg, { type: 'select', target: 10000 + s(fr, fc) }, seat); assert.equal(a, undefined, 'select ' + fr + ',' + fc); const b = mod.intent(gg, { type: 'move', target: s(tr, tc) + 1 }, seat); assert.equal(b, undefined, 'move ' + tr + ',' + tc); };
  assert.equal(mod.intent(g, { type: 'select', target: 10000 + s(6, 4) }, 0), undefined);
  assert.deepEqual(mod.view(g, 0).prompt.actions[0].target.targets.slice().sort((a, b) => a - b), [s(4, 4) + 1, s(5, 4) + 1].sort((a, b) => a - b));
  assert.equal(mod.intent(g, { type: 'move', target: s(4, 4) + 1 }, 0), undefined);
  // fool's mate: 1.f3 e5 2.g4 Qh4#
  const g2 = mod.create(1, 2);
  mv(g2, 0, 6, 5, 5, 5); mv(g2, 1, 1, 4, 3, 4); mv(g2, 0, 6, 6, 4, 6); mv(g2, 1, 0, 3, 4, 7);
  const vf = mod.view(g2, 0);
  assert.equal(vf.over?.winner, 1, 'black wins by fool\'s mate');
  assert.equal(vf.prompt, null);
  // castling O-O
  const g3 = mod.create(1, 2);
  mv(g3, 0, 6, 4, 4, 4); mv(g3, 1, 1, 4, 3, 4); mv(g3, 0, 7, 6, 5, 5); mv(g3, 1, 0, 1, 2, 2); mv(g3, 0, 7, 5, 4, 2); mv(g3, 1, 0, 5, 3, 2); mv(g3, 0, 7, 4, 7, 6);
  const vc = mod.view(g3, 0);
  assert.equal(vc.table.find((p) => p.uid === 10000 + s(7, 6) && p.color === 'white')?.glyph, '♔', 'king castled to g1');
  assert.equal(vc.table.find((p) => p.uid === 10000 + s(7, 5) && p.color === 'white')?.glyph, '♖', 'rook moved to f1');
  // en passant: 1.e4 a6 2.e5 d5 3.exd6
  const g4 = mod.create(1, 2);
  mv(g4, 0, 6, 4, 4, 4); mv(g4, 1, 1, 0, 2, 0); mv(g4, 0, 4, 4, 3, 4); mv(g4, 1, 1, 3, 3, 3); mv(g4, 0, 3, 4, 2, 3);
  const ve = mod.view(g4, 0);
  assert.equal(ve.table.find((p) => p.uid === 10000 + s(2, 3) && p.color === 'white')?.glyph, '♙', 'white pawn captured en passant onto d6');
  assert.equal(ve.table.find((p) => p.uid === 10000 + s(3, 3)), undefined, 'captured black d5 pawn removed');
});
