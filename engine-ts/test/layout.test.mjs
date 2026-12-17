import test from 'node:test';
import assert from 'node:assert/strict';
import { solveTable, tableLayoutFromSimple } from '../dist/layout.js';
import '../dist/cardengine/games/register-all.js';
import { getGame } from '../dist/cardengine/games/module.js';

const view = {
  game: 'x', title: 'X', you: 0,
  seats: [
    { seat: 0, name: 'P1', alive: true, status: ['hp 5'], handCount: 2, hand: [{ uid: 1, name: 'A' }, { uid: 2, name: 'B' }], zones: { board: [{ uid: 10, name: 'u', pos: 2 }, { uid: 11, name: 'v', pos: 1 }, { uid: 12, name: 'w', pos: 0 }] } },
    { seat: 1, name: 'P2', alive: true, status: [], handCount: 3, hand: [], zones: { board: [{ uid: 20, name: 'x', pos: 0 }] } },
  ],
  table: [{ uid: 30, name: 'T' }],
  chips: [], turn: { actor: 0, step: 's', round: 1 },
};

test('layout: region rects nest and normalize to 0..1 of the design', () => {
  const solved = solveTable(view, {
    design: { w: 1600, h: 900 },
    root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
      { id: 'top', rect: { x: 0.2, y: 0.1, w: 0.6, h: 0.2 }, source: { kind: 'table' }, layout: { type: 'row' }, item: { shape: 'card' } },
      { id: 'nested', rect: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, children: [{ id: 'leaf', rect: { x: 0, y: 0, w: 0.5, h: 0.5 }, source: { kind: 'seat', seat: 'self', zone: 'hand' }, item: { shape: 'card' } }] },
    ] },
  });
  const top = solved.regions.find((r) => r.id === 'top');
  assert.ok(top && Math.abs(top.x - 0.2) < 1e-9 && Math.abs(top.w - 0.6) < 1e-9, 'top region absolute rect');
  const leaf = solved.regions.find((r) => r.id === 'leaf');
  assert.ok(leaf && Math.abs(leaf.x - 0.5) < 1e-9 && Math.abs(leaf.y - 0.5) < 1e-9 && Math.abs(leaf.w - 0.25) < 1e-9, 'nested leaf scaled by parent');
  const t = solved.items.find((i) => i.zone === 'table');
  assert.ok(t && t.x >= 0.2 - 1e-9 && t.x + t.w <= 0.8 + 1e-9, 'item placed inside its region');
});

test('layout: sortBy orders items (positional board by pos)', () => {
  const solved = solveTable(view, {
    design: { w: 1600, h: 900 },
    root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
      { id: 'board', rect: { x: 0, y: 0, w: 1, h: 1 }, source: { kind: 'allSeats', zone: 'board' }, layout: { type: 'row', sortBy: [{ field: 'pos' }] }, item: { shape: 'card' } },
    ] },
  });
  const board = solved.items.filter((i) => i.zone === 'board');
  assert.deepEqual(board.map((i) => i.name), ['w', 'x', 'v', 'u'], 'sorted by pos: pos0 (w,x), pos1 (v), pos2 (u)');
  assert.ok(board[0].x < board[1].x && board[1].x < board[2].x, 'x increases with order');
});

test('layout: z declares paint order (higher z paints later); nested regions inherit parent z', () => {
  const solved = solveTable(view, {
    design: { w: 100, h: 100 },
    root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
      { id: 'low', rect: { x: 0, y: 0, w: 0.5, h: 1 }, z: 1, source: { kind: 'table' } },
      { id: 'high', rect: { x: 0.5, y: 0, w: 0.5, h: 1 }, z: 10, source: { kind: 'seat', seat: 'self', zone: 'hand' } },
    ] },
  });
  assert.ok(solved.items[0].z < solved.items[solved.items.length - 1].z, 'sorted ascending by z');
  assert.ok(solved.items.every((i) => i.z >= 1), 'items inherit region z');
});

test('layout: free layout places by x/y fields (2D) and zField affects z', () => {
  const v2 = { ...view, table: [
    { uid: 40, name: 'A', x: 0.1, y: 0.1, layer: 2 },
    { uid: 41, name: 'B', x: 0.8, y: 0.9, layer: 1 },
  ] };
  const solved = solveTable(v2, {
    design: { w: 100, h: 100 },
    root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
      { id: 'free', rect: { x: 0, y: 0, w: 1, h: 1 }, z: 0, source: { kind: 'table' }, layout: { type: 'free', xField: 'x', yField: 'y', zField: 'layer' }, item: { shape: 'circle', w: 0.1, h: 0.1 } },
    ] },
  });
  const a = solved.items.find((i) => i.name === 'A'); const b = solved.items.find((i) => i.name === 'B');
  assert.ok(Math.abs(a.x - 0.1) < 1e-9 && Math.abs(a.y - 0.1) < 1e-9, 'A at x/y 0.1/0.1');
  assert.ok(Math.abs(b.x - 0.8) < 1e-9 && Math.abs(b.y - 0.9) < 1e-9, 'B at x/y 0.8/0.9');
  assert.ok(b.z < a.z, 'z follows the data layer field (1 < 2)');
});

test('layout: shape + faceDown + seat plate', () => {
  const solved = solveTable(view, {
    design: { w: 100, h: 100 },
    root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
      { id: 'info', rect: { x: 0, y: 0, w: 1, h: 0.2 }, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
      { id: 'opp', rect: { x: 0, y: 0.3, w: 1, h: 0.3 }, source: { kind: 'seat', seat: 1, zone: 'hand' }, item: { shape: 'card', faceDown: true } },
    ] },
  });
  assert.equal(solved.items.filter((i) => i.kind === 'plate').length, 2, 'one plate per seat');
  const backs = solved.items.filter((i) => i.seat === 1 && i.zone === 'hand');
  assert.ok(backs.length > 0 && backs.every((i) => i.faceDown), 'opponent hands are face down backs');
});

test('layout: tableLayoutFromSimple builds a valid tree for every one of the 10 games', () => {
  for (const id of ['blackjack', 'uno', 'gofish', 'loveletter', 'doudizhu', 'holdem', 'werewolf', 'autochess', 'hearthstone', 'sanguosha', 'gomoku', 'reversi', 'connect4', 'xiangqi', 'chess']) {
    const tl = tableLayoutFromSimple(id);
    assert.ok(tl.root && tl.root.rect && Array.isArray(tl.root.children), `${id}: has a region tree`);
    const mod = getGame(id);
    if (mod) {
      const seats = mod.minSeats;
      const g = mod.create(7, seats);
      const solved = solveTable(mod.view(g, 0), tl);
      assert.ok(solved.items.length >= 1, `${id}: solved >= 1 item (${solved.items.length})`);
      for (const it of solved.items) {
        assert.ok(it.x >= -1e-9 && it.y >= -1e-9 && it.w >= 0 && it.h >= 0, `${id}: item within bounds`);
      }
    }
  }
});

test('layout: fan places card centres on an arc (middle higher), angles out, and scales with card count', () => {
  const mk = (n) => ({ game: 'x', title: 'X', you: 0, seats: [{ seat: 0, name: 'P1', alive: true, status: [], handCount: n, hand: Array.from({ length: n }, (_, i) => ({ uid: i + 1, name: String(i) })) }], table: [], chips: [], turn: { actor: 0, step: 's', round: 1 } });
  const layout = { design: { w: 1600, h: 900 }, root: { id: 'r', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [{ id: 'h', rect: { x: 0.1, y: 0.5, w: 0.8, h: 0.4 }, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'fan', arc: 6 }, item: { shape: 'card' } }] } };
  for (const n of [3, 7, 17, 25]) {
    const solved = solveTable(mk(n), layout);
    const cards = solved.items.filter((i) => i.zone === 'hand');
    assert.equal(cards.length, n);
    const mid = cards[Math.floor(n / 2)];
    assert.ok(cards[0].y > mid.y && cards[n - 1].y > mid.y, `n=${n}: ends lower than middle (arc)`);
    assert.ok(cards[0].rotate < 0 && cards[n - 1].rotate > 0, `n=${n}: ends rotate outward`);
    assert.equal(cards[0].rotate, -cards[n - 1].rotate, `n=${n}: symmetric fan`);
    assert.ok(Math.abs(cards[0].y - cards[n - 1].y) < 1e-9, `n=${n}: left/right symmetric height`);
  }
  const spread = (n) => { const c = solveTable(mk(n), layout).items.filter((i) => i.zone === 'hand'); return Math.abs(c[n - 1].rotate - c[0].rotate); };
  assert.ok(spread(17) > spread(7), 'more cards -> wider fan');
  assert.ok(spread(25) <= 46 + 1e-6, 'fan spread is capped');
});
