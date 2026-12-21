// Layout solver — turns (GameView, TableLayout) into a flat list of positioned draw items.
//
// A TableLayout is a tree of REGIONS. Each region is a rectangle (normalized 0..1, relative to its parent),
// and declares:
//   · source  — which objects it shows (table / seat zone / all seats flattened / seat info)
//   · layout  — how objects are arranged inside the rect (row / grid / fan / stack / free x-y-z / ring)
//   · item    — how each object is drawn (shape / size / face fields / face-down / rotation)
//   · z       — paint order (regions and items)
// Regions can nest and scale with the parent, so one layout works at any screen size. The solver is pure
// (no DOM) and unit-tested: given a view it returns deterministic rectangles, ordering and z.
import type { GameView, CardView, CellView } from './cardengine/games/module.js';
import { layoutFor } from './presentation.js';

export interface Rect { x: number; y: number; w: number; h: number }
export type RegionSource =
  | { kind: 'table' }
  /** view.cells — interactive board cells; placed by their grid row/col (or free x/y), may be EMPTY */
  | { kind: 'cells' }
  | { kind: 'seat'; seat: 'self' | 'each' | 'other' | number; zone?: string }
  | { kind: 'allSeats'; zone: string }
  | { kind: 'seatInfo'; seat: 'each' | 'self' | number }
  | { kind: 'lastPlay'; seat: number };
export interface RegionLayout {
  type: 'row' | 'grid' | 'fan' | 'stack' | 'free' | 'ring' | 'perSeat';
  gap?: number;
  cols?: number;
  arc?: number;
  overlap?: number;
  radius?: number;
  /** sort the objects in this region by numeric/string fields (e.g. pos for a positional board) */
  sortBy?: { field: string; dir?: 'asc' | 'desc' }[];
  /** free layout: data fields used for x / y / z (normalized to the region) */
  xField?: string; yField?: string; zField?: string;
  /** free layout: interpret x/y as the item CENTRE (default: top-left) */
  center?: boolean;
}
export interface ItemStyle {
  shape?: 'card' | 'cell' | 'rect' | 'roundRect' | 'circle' | 'capsule' | 'polygon' | 'plate';
  /** item size as a fraction of the region (default: computed from the layout) */
  w?: number; h?: number;
  /** data field -> display field mapping (default name/rank/suit/note) */
  faceMap?: Record<string, string>;
  /** hide the face (a card back) when true or when the named data field is truthy */
  faceDown?: boolean | { when: string };
  /** rotate each item by this numeric data field (degrees) */
  rotateField?: string;
  /** per-item z offset from this data field */
  zField?: string;
}
export interface Region {
  id?: string;
  rect: Rect;
  z?: number;
  label?: string;
  source?: RegionSource;
  layout?: RegionLayout;
  item?: ItemStyle;
  /** draw a static board grid behind the children (lines + optional dots at intersections) */
  grid?: { rows: number; cols?: number; lines?: boolean; dots?: boolean; edges?: boolean };
  children?: Region[];
}
export interface TableLayout { design: { w: number; h: number }; root: Region }

export interface SolvedItem {
  uid: number;
  kind: 'card' | 'cell' | 'plate' | 'note';
  name: string; rank?: string; suit?: string; note?: string;
  seat?: number; zone?: string;
  shape: string;
  /** absolute normalized rect (0..1 of the design) */
  x: number; y: number; w: number; h: number;
  z: number; faceDown: boolean; rotate?: number;
  /** rotation pivot in the item's own coordinates (0..1,0..1); default center */
  pivot?: { x: number; y: number };
  /** plate text (seat name / status) */
  text?: string;
  /** glyph/colour for tiles/pieces (characters like 車/♞/●) */
  glyph?: string;
  color?: string;
  /** board cell coordinates (for cells) */
  row?: number; col?: number;
  data?: Record<string, unknown>;
}

/** A static grid line (absolute normalized coords) drawn behind cells/pieces. */
export interface SolvedGrid {
  id: string;
  x1: number; y1: number; x2: number; y2: number;
  kind: 'line' | 'dot';
  z: number;
}
export interface SolvedRegion { id: string; label?: string; x: number; y: number; w: number; h: number; z: number }
export interface SolvedTable { design: { w: number; h: number }; regions: SolvedRegion[]; items: SolvedItem[]; grids?: SolvedGrid[] }

function num(v: unknown, d = 0): number { const n = Number(v); return Number.isFinite(n) ? n : d; }
function sortItems<T extends Record<string, unknown>>(items: T[], sortBy: { field: string; dir?: 'asc' | 'desc' }[] | undefined): T[] {
  if (!sortBy || sortBy.length === 0) return items;
  return [...items].sort((a, b) => {
    for (const s of sortBy) {
      const av = a[s.field], bv = b[s.field];
      let d = 0;
      if (typeof av === 'number' || typeof bv === 'number') d = num(av) - num(bv);
      else d = String(av ?? '').localeCompare(String(bv ?? ''));
      if (d !== 0) return s.dir === 'desc' ? -d : d;
    }
    return 0;
  });
}

function collectSource(view: GameView, src: RegionSource | undefined): { seat?: number; zone: string; cards: (CardView & { faceDown?: boolean })[]; plate?: { name: string; status: string[]; handCount?: number }; note?: string }[] {
  if (!src || src.kind === 'cells') return [];
  if (src.kind === 'table') return [{ zone: 'table', cards: (view.table ?? []) as CardView[] }];
  if (src.kind === 'seatInfo') {
    const seats = src.seat === 'each' ? view.seats
      : src.seat === 'self' ? view.seats.filter((s) => s.seat === view.you)
      : view.seats.filter((s) => s.seat === src.seat);
    return seats.map((s) => {
      // Hand counts are drawn as a badge on the seat plate by the renderer (all other seats), and for
      // 2-player games the other hand is also shown as card backs in the opponent hand dock.
      return { seat: s.seat, zone: 'info', cards: [], plate: { name: s.name, status: s.status, handCount: s.handCount } };
    });
  }
  if (src.kind === 'lastPlay') {
    // Last action of a seat (what they played / "过" / bid): comes from the generic action-event history
    // merged into the view by the client (view.lastPlays), so EVERY game shows others' plays the same way.
    const lp = (view.lastPlays ?? []).find((x) => x.seat === src.seat);
    if (!lp) return [];
    if (lp.items && lp.items.length) {
      return [{ seat: src.seat, zone: 'lastPlay', cards: lp.items.map((c, i) => ({
        uid: -5000 - src.seat * 100 - i, name: String(c.name ?? ''), rank: c.rank !== undefined ? String(c.rank) : undefined,
        suit: c.suit !== undefined ? String(c.suit) : undefined, kind: c.kind, faceDown: false,
      })) }];
    }
    return [{ seat: src.seat, zone: 'lastPlay', cards: [], note: lp.text }];
  }
  if (src.kind === 'allSeats') {
    const out: (CardView & { faceDown?: boolean })[] = [];
    for (const s of view.seats) for (const c of (s.zones?.[src.zone] ?? [])) out.push(c);
    return [{ zone: src.zone, cards: out }];
  }
  // seat zone
  const seats = src.seat === 'each' ? view.seats
    : src.seat === 'other' ? view.seats.filter((s) => s.seat !== view.you)
    : view.seats.filter((s) => s.seat === (src.seat === 'self' ? view.you : src.seat));
  const zone = src.zone ?? 'hand';
  return seats.map((s) => {
    if (zone === 'hand') {
      const cards = s.hand?.length ? s.hand.slice() : [];
      // Other players' hands: ONLY two-player games show the other hand (as card backs). In 3+ player
      // games other hands are hidden — only the hand COUNT is shown on the seat plate. This is enforced
      // here regardless of whether the view exposes the cards, so no hidden info leaks into the DOM.
      if (s.seat !== view.you) {
        if (view.seats.length === 2) {
          const n = Math.min(Math.max(s.handCount, cards.length), 24);
          const backs: (CardView & { faceDown?: boolean })[] = [];
          for (let i = 0; i < n; i++) backs.push({ uid: -1000 - s.seat * 100 - i, name: '?', faceDown: true });
          return { seat: s.seat, zone, cards: backs };
        }
        return { seat: s.seat, zone, cards: [] };
      }
      return { seat: s.seat, zone, cards };
    }
    return { seat: s.seat, zone, cards: (s.zones?.[zone] ?? []).slice() };
  });
}

/** Solve a table layout against a view. Pure function: same inputs -> same output. */
export function solveTable(view: GameView, layout: TableLayout, hostAspect?: number): SolvedTable {
  // The stage is always uniformly scaled from the design canvas (same aspect ratio), so layout math
  // runs in design-pixel space; hostAspect is accepted for callers but does not distort coordinates.
  const designAspect = layout.design.w / Math.max(1, layout.design.h);
  const AS = hostAspect && Number.isFinite(hostAspect) && hostAspect > 0 ? hostAspect : designAspect;
  void AS;
  const regions: SolvedRegion[] = [];
  const items: SolvedItem[] = [];
  const grids: SolvedGrid[] = [];
  let autoZ = 0;

  function placeCards(cards: (CardView & { faceDown?: boolean })[], seat: number | undefined, zone: string,
    rAbs: Rect, regionZ: number, lay: RegionLayout | undefined, style: ItemStyle | undefined, _design?: { w: number; h: number }) {
    let list: (Record<string, unknown> & { __card: CardView & { faceDown?: boolean } })[] = cards.map((c) => ({ ...(c as unknown as Record<string, unknown>), __card: c as CardView & { faceDown?: boolean } }));
    list = sortItems(list, lay?.sortBy);
    const n = list.length;
    if (n === 0) return;
    const type = lay?.type ?? 'row';
    const shape = style?.shape ?? 'card';
    // LOCAL coordinates (0..1 inside the region), later scaled by the region's absolute rect.
    // local item size defaults: 1/n wide row, full height.
    const defW = style?.w !== undefined ? style.w : Math.min(1 / n, 0.16);
    const defH = style?.h ?? 0.82;
    const gap = lay?.gap ?? 0;
    for (let i = 0; i < n; i++) {
      const c = (list[i]!.__card) as CardView & { faceDown?: boolean } & Record<string, unknown>;
      const data = list[i]!;
      let lx = 0, ly = 0, lw = defW, lh = defH, rot: number | undefined;
      let rotPivot: { x: number; y: number } | undefined;
      if (type === 'grid') {
        const cols = Math.max(1, lay?.cols ?? Math.ceil(Math.sqrt(n)));
        const rows = Math.max(1, Math.ceil(n / cols));
        lw = style?.w ?? 1 / cols; lh = style?.h ?? 1 / rows;
        lx = (i % cols) * lw; ly = Math.floor(i / cols) * lh;
      } else if (type === 'fan') {
        // Fan: card CENTRES lie on a circular arc around a pivot below the hand; each card is rotated
        // outward. More cards => wider total angle (capped), so the fan keeps its shape at any hand size.
        const lwN = style?.w ?? Math.min(0.16, Math.max(0.05, 0.92 / Math.max(1, n)));
        const lhN = style?.h ?? 0.85;
        const n2 = Math.max(2, n - 1);
        const totalDeg = Math.min(46, (lay?.arc ?? 6) * n2);   // total fan spread, capped at 46°
        const half = totalDeg * Math.PI / 360;
        const Wpx = rAbs.w * AS, Hpx = rAbs.h;
        const chord = Math.max(1e-6, (1 - lwN) * Wpx);
        const R = half > 1e-4 ? (chord / 2) / Math.sin(half) : 1e9; // arc radius in px
        const Rrel = R / Math.max(1e-6, Wpx);                      // radius in local-width units
        const t = n === 1 ? 0.5 : i / (n - 1);
        const ang = (t - 0.5) * (totalDeg * Math.PI / 180);
        // arc centre in local coords: x=0.5, y = pivot; middle card centre sits at pivotY - Rrel*(H? )...
        // Work in px for y: centre_px = pivotPx - R*cos(ang), where pivotPx = y0px + R and y0px = bottom-aligned
        // middle centre.
        const y0px = Hpx - (lhN * Hpx) / 2;      // middle card centre (bottom aligned)
        const pivotPx = y0px + R;                 // arc centre below the hand
        const cxp = Wpx / 2 + R * Math.sin(ang);  // card centre x (px)
        const cyp = pivotPx - R * Math.cos(ang);  // card centre y (px)
        lx = cxp / Wpx - lwN / 2;
        ly = cyp / Hpx - lhN / 2;
        lw = lwN; lh = lhN;
        rot = ang * 180 / Math.PI;
        rotPivot = { x: 0.5, y: 0.5 }; // rotate about the card's own centre (positions already on the arc)
        void Rrel;
      } else if (type === 'stack') {
        lw = style?.w ?? 0.5; lh = style?.h ?? 0.85;
        lx = n === 1 ? (1 - lw) / 2 : (i * (1 - lw) * 0.6) / (n - 1);
        ly = (1 - lh) / 2;
      } else if (type === 'free') {
        lw = style?.w ?? 0.12; lh = style?.h ?? 0.5;
        const xf = lay?.xField ?? 'x', yf = lay?.yField ?? 'y';
        const cx0 = data[xf] !== undefined ? num(data[xf]) : i * lw;
        const cy0 = data[yf] !== undefined ? num(data[yf]) : 0;
        lx = lay?.center ? cx0 - lw / 2 : cx0;
        ly = lay?.center ? cy0 - lh / 2 : cy0;
      } else if (type === 'ring') {
        lw = style?.w ?? 0.12; lh = style?.h ?? 0.2;
        const ang = -Math.PI / 2 + (i / n) * Math.PI * 2;
        lx = 0.5 + Math.cos(ang) * 0.38 - lw / 2; ly = 0.5 + Math.sin(ang) * 0.38 - lh / 2;
      } else { // row
        // Row (used for hands, piles and last plays): every card keeps its own size; when the row
        // overflows the region the cards OVERLAP horizontally (never shrink / never fan).
        lw = defW; lh = defH;
        const need = n * lw + Math.max(0, n - 1) * gap * lw;
        if (n > 1 && need > 1) {
          const step = (1 - lw) / (n - 1);
          lx = i * step; ly = (1 - lh) / 2;
        } else {
          const total = n * lw + Math.max(0, n - 1) * gap * lw;
          lx = (1 - total) / 2 + i * (lw + gap * lw); ly = (1 - lh) / 2;
        }
      }
      // absolute (scaled into the region rect)
      let x = rAbs.x + lx * rAbs.w, y = rAbs.y + ly * rAbs.h, w = lw * rAbs.w, h = lh * rAbs.h;
      // Keep cards from distorting: in design pixels a card is ~0.70 aspect (w/h). Fit the longer side
      // and keep the centre, so a card is never stretched into a tall/squat rectangle by its region.
      if (shape === 'card') {
        // in stage pixels: x spans AS units, y spans 1 unit
        const pxW = w * AS, pxH = h; const target = 0.70;
        let nW = pxW, nH = pxH;
        if (pxH > 0) nW = pxH * target;
        if (nW > pxW) { nW = pxW; nH = pxW / target; }
        if (nH > pxH) { nH = pxH; nW = pxH * target; }
        const cx = x + w / 2, cy = y + h / 2;
        w = nW / AS; h = nH; x = cx - w / 2; y = cy - h / 2;
      }
      // z: region z + index, plus optional data zField (layout or item style)
      const zf = lay?.zField ?? style?.zField;
      const z = regionZ + i * 0.001 + (zf ? num(c[zf]) : 0);
      let faceDown = !!c.faceDown;
      if (style?.faceDown === true) faceDown = true;
      else if (style?.faceDown && typeof style.faceDown === 'object') faceDown = !!c[style.faceDown.when];
      if (style?.rotateField !== undefined) rot = num(c[style.rotateField], rot ?? 0);
      items.push({
        uid: num(c.uid), kind: 'card', name: String(c.name ?? ''), rank: c.rank !== undefined ? String(c.rank) : undefined,
        suit: c.suit !== undefined ? String(c.suit) : undefined, note: c.note !== undefined ? String(c.note) : undefined,
        ...(c.glyph !== undefined ? { glyph: String(c.glyph) } : {}), ...(c.color !== undefined ? { color: String(c.color) } : {}),
        seat, zone, shape, x, y, w, h, z, faceDown, ...(rot !== undefined ? { rotate: rot } : {}), ...(rotPivot ? { pivot: rotPivot } : {}),
        data: (c as Record<string, unknown>),
      });
    }
  }

  /** Place board cells (view.cells) on a regular grid (row/col) or by free x/y fields. */
  function placeCells(cells: CellView[], rAbs: Rect, regionZ: number, lay: RegionLayout | undefined, style: ItemStyle | undefined) {
    const n = cells.length;
    if (n === 0) return;
    const rows = Math.max(1, ...cells.map((c) => (c.row ?? 0) + 1));
    const cols = Math.max(1, ...cells.map((c) => (c.col ?? 0) + 1));
    const cellW = style?.w ?? 1 / cols;
    const cellH = style?.h ?? 1 / rows;
    const type = lay?.type ?? 'grid';
    for (let i = 0; i < n; i++) {
      const c = cells[i]!;
      let lx: number, ly: number;
      if (type === 'free') {
        lx = num((c as Record<string, unknown>)[lay?.xField ?? 'x'], 0);
        ly = num((c as Record<string, unknown>)[lay?.yField ?? 'y'], 0);
      } else {
        lx = num(c.col, i % cols) * cellW;
        ly = num(c.row, Math.floor(i / cols)) * cellH;
      }
      const x = rAbs.x + lx * rAbs.w, y = rAbs.y + ly * rAbs.h;
      items.push({
        uid: num(c.uid), kind: 'cell', name: String(c.hint ?? ''), zone: 'cell', shape: style?.shape ?? 'cell',
        x, y, w: cellW * rAbs.w, h: cellH * rAbs.h, z: regionZ + i * 0.001,
        faceDown: false, ...(c.row !== undefined ? { row: c.row } : {}), ...(c.col !== undefined ? { col: c.col } : {}),
        data: { ...c },
      });
    }
  }

  function walk(region: Region, parentAbs: Rect, parentZ: number) {
    const rect = region.rect;
    const item = region.item;
    const rAbs: Rect = { x: parentAbs.x + rect.x * parentAbs.w, y: parentAbs.y + rect.y * parentAbs.h, w: rect.w * parentAbs.w, h: rect.h * parentAbs.h };
    const z = region.z ?? parentZ + (autoZ += 0.01);
    regions.push({ id: region.id ?? `r${regions.length}`, ...(region.label ? { label: region.label } : {}), ...rAbs, z });

    if (region.grid) {
      // static board grid: one line per row/col through the CENTRE of each cell (intersections at cell centres,
      // matching empty cells placed on a rows×cols grid: cell (r,c) covers [c/cols,(c+1)/cols] × [r/rows,(r+1)/rows]).
      const rows = Math.max(1, region.grid.rows); const cols = Math.max(1, region.grid.cols ?? rows);
      const edge = !!region.grid.edges;
      // non-edge: one line through each cell centre (rows lines + cols lines); edge: lines on the
      // outer boundaries too (rows+1 vertical divisions + cols+1 horizontal divisions)
      for (let r = 0; r < (edge ? rows + 1 : rows); r++) {
        const y = rAbs.y + (edge ? r / rows : (r + 0.5) / rows) * rAbs.h;
        grids.push({ id: `${region.id ?? 'g'}-h${r}`, x1: rAbs.x, y1: y, x2: rAbs.x + rAbs.w, y2: y, kind: 'line', z });
      }
      for (let c = 0; c < (edge ? cols + 1 : cols); c++) {
        const x = rAbs.x + (edge ? c / cols : (c + 0.5) / cols) * rAbs.w;
        grids.push({ id: `${region.id ?? 'g'}-v${c}`, x1: x, y1: rAbs.y, x2: x, y2: rAbs.y + rAbs.h, kind: 'line', z });
      }
      if (region.grid.dots) for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const x = rAbs.x + ((c + 0.5) / cols) * rAbs.w, y = rAbs.y + ((r + 0.5) / rows) * rAbs.h;
        grids.push({ id: `${region.id ?? 'g'}-d${r}-${c}`, x1: x, y1: y, x2: x, y2: y, kind: 'dot', z });
      }
    }
    if (region.source?.kind === 'cells') {
      placeCells(view.cells ?? [], rAbs, z, region.layout, region.item);
    } else if (region.source) {
      const groups = collectSource(view, region.source);
      // perSeat: split the region into one column per seat group (each player gets their own hand dock)
      if (region.layout?.type === 'perSeat' && groups.length > 1) {
        const colW = rAbs.w / groups.length;
        for (let gi = 0; gi < groups.length; gi++) {
          const g = groups[gi]!;
          const sub: Rect = { x: rAbs.x + gi * colW + colW * 0.02, y: rAbs.y, w: colW * 0.96, h: rAbs.h };
          placeCards(g.cards, g.seat, g.zone, sub, z, { ...region.layout, type: 'row' }, item, layout.design);
        }
      } else for (const g of groups) {
        if (g.plate) {
          // seat info plate (avatar + name + status), one per seat
          const gi = groups.indexOf(g);
          const sw = 1 / Math.max(1, groups.length);
          const px = rAbs.x + gi * sw * rAbs.w, py = rAbs.y;
          const seatInfo = view.seats.find((s) => s.seat === g.seat);
          items.push({
            uid: -1, kind: 'plate', name: g.plate.name, text: `${g.plate.name}\n${g.plate.status.join(' · ')}`,
            seat: g.seat, zone: 'info', shape: 'plate', x: px, y: py, w: sw * rAbs.w * 0.96, h: rAbs.h, z: z + 0.001,
            faceDown: false,
            data: {
              seat: g.seat, handCount: g.plate?.handCount ?? seatInfo?.handCount ?? 0, alive: seatInfo?.alive ?? true,
              self: g.seat === view.you, actor: view.turn?.actor === g.seat,
            },
          });
        } else if (g.note !== undefined && g.cards.length === 0) {
          items.push({
            uid: -1, kind: 'note', name: g.note, text: g.note, seat: g.seat, zone: g.zone, shape: 'note',
            x: rAbs.x + rAbs.w * 0.08, y: rAbs.y + rAbs.h * 0.2, w: rAbs.w * 0.84, h: Math.min(rAbs.h * 0.6, 0.075), z: z + 0.001, faceDown: false,
          });
        } else {
          placeCards(g.cards, g.seat, g.zone, rAbs, z, region.layout, item, layout.design);
        }
      }
    }
    for (const c of region.children ?? []) walk(c, rAbs, z);
  }

  walk(layout.root, { x: 0, y: 0, w: 1, h: 1 }, 0);
  // normalize non-overlapping? no — z decides paint order
  items.sort((a, b) => a.z - b.z);
  // exempt cells contain both view cells AND view.table pieces that carry x/y (board pieces) — the
  // region's source 'cells' pulls view.cells; pieces on the board are emitted from view.table by a
  // separate free-layout region in the game's layout (see gomoku layout).
  return { design: layout.design, regions, items, ...(grids.length ? { grids } : {}) };
}

/** Convert the older simple LayoutView (GAME_LAYOUTS) into a TableLayout tree (back-compat "sugar"). */
export function tableLayoutFromSimple(gameId: string, design = { w: 1600, h: 900 }): TableLayout {
  const l = layoutFor(gameId);
  const seatLayout = l.seats?.layout ?? 'line';
  const children: Region[] = [];
  // seat info strip at the top
  children.push({ id: 'seats', rect: { x: 0.02, y: 0.01, w: 0.96, h: 0.07 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } });
  // central table (view.table)
  children.push({ id: 'table', rect: { x: 0.22, y: 0.30, w: 0.56, h: 0.22 }, z: 2, source: { kind: 'table' }, layout: { type: 'row', gap: 0.1 }, item: { shape: 'card' } });
  // per-seat custom zones (board-like), e.g. 随从 / 战场
  const zoneNames = Object.keys(l.zones ?? {}).filter((z) => z !== 'table' && z !== 'dealer' && z !== 'hand');
  for (let i = 0; i < zoneNames.length; i++) {
    const z = zoneNames[i]!;
    const zl = l.zones![z]!;
    if (z === '战场') {
      children.push({ id: 'board-all', rect: { x: 0.1, y: 0.34, w: 0.8, h: 0.2 }, z: 3, source: { kind: 'allSeats', zone: z }, layout: { type: 'grid', cols: zl.cols ?? 7, sortBy: zl.orderedBy ? [{ field: zl.orderedBy }] : undefined }, item: { shape: 'card' } });
    } else {
      children.push({ id: `zone-self-${z}`, rect: { x: 0.1, y: 0.34, w: 0.8, h: 0.16 + i * 0.16 }, z: 3 + i, source: { kind: 'seat', seat: 'self', zone: z }, layout: { type: 'row', gap: 0.1 }, item: { shape: 'card' } });
      children.push({ id: `zone-next-${z}`, rect: { x: 0.1, y: 0.22 - i * 0.12, w: 0.8, h: 0.14 }, z: 2 + i, source: { kind: 'seat', seat: 'next' as unknown as number, zone: z }, layout: { type: 'row', gap: 0.1 }, item: { shape: 'card' } });
    }
  }
  // my hand at the bottom
  children.push({ id: 'hand-self', rect: { x: 0.14, y: 0.76, w: 0.72, h: 0.22 }, z: 5, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'fan', arc: 14 }, item: { shape: 'card', w: 0.1, h: 0.85 } });
  // other hands (card backs) along the top when seats > 1
  if (seatLayout === 'ring') {
    children.push({ id: 'hand-others', rect: { x: 0.1, y: 0.09, w: 0.8, h: 0.1 }, z: 2.5, source: { kind: 'seat', seat: 'each', zone: 'hand' }, layout: { type: 'row' }, item: { shape: 'card', faceDown: true } });
  }
  return { design, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children } };
}


// ------------------------------------------------------------------ per-game region trees (the DSL data)
/** Rich, explicit layout trees for the 10 games. Each region has a rect + data source + arrangement +
 *  item style; z decides paint order. Missing zones simply render nothing. */
export const GAME_TABLE_LAYOUTS: Record<string, TableLayout> = {
  // ---- board games: 1200×900 design (4:3); boards are pixel-square so pieces stay round ----
  chess: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.012, w: 0.96, h: 0.075 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    // 8×8 board: 675×675 px square (w 0.4219 of 1600, h 0.75 of 900)
    { id: 'board-grid', rect: { x: 0.289, y: 0.12, w: 0.4219, h: 0.75 }, z: 2, grid: { rows: 8, cols: 8, lines: false, dots: false },
      children: [
        { id: 'cells', rect: { x: 0, y: 0, w: 1, h: 1 }, z: 2, source: { kind: 'cells' }, layout: { type: 'grid' }, item: { shape: 'cell' } },
        { id: 'pieces', rect: { x: 0, y: 0, w: 1, h: 1 }, z: 3, source: { kind: 'table' }, layout: { type: 'free', xField: 'x', yField: 'y', center: true }, item: { shape: 'circle', w: 0.105, h: 0.1067 } },
      ] },
  ] } },
  reversi: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.012, w: 0.96, h: 0.075 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'board-grid', rect: { x: 0.289, y: 0.12, w: 0.4219, h: 0.75 }, z: 2, grid: { rows: 8, cols: 8, lines: true, dots: false, edges: true },
      children: [
        { id: 'cells', rect: { x: 0, y: 0, w: 1, h: 1 }, z: 2, source: { kind: 'cells' }, layout: { type: 'grid' }, item: { shape: 'cell' } },
        { id: 'pieces', rect: { x: 0, y: 0, w: 1, h: 1 }, z: 3, source: { kind: 'table' }, layout: { type: 'free', xField: 'x', yField: 'y', center: true }, item: { shape: 'circle', w: 0.090, h: 0.0926 } },
      ] },
  ] } },
  gomoku: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.012, w: 0.96, h: 0.075 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'board-grid', rect: { x: 0.289, y: 0.12, w: 0.4219, h: 0.75 }, z: 2, grid: { rows: 15, cols: 15, lines: true, dots: true },
      children: [
        { id: 'cells', rect: { x: 0, y: 0, w: 1, h: 1 }, z: 2, source: { kind: 'cells' }, layout: { type: 'grid' }, item: { shape: 'cell' } },
        { id: 'pieces', rect: { x: 0, y: 0, w: 1, h: 1 }, z: 3, source: { kind: 'table' }, layout: { type: 'free', xField: 'x', yField: 'y', center: true }, item: { shape: 'circle', w: 0.049, h: 0.050 } },
      ] },
  ] } },
  xiangqi: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.012, w: 0.96, h: 0.075 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    // 9×10 grid: cell 67.5px → 607.5×675 px; square cells so the round pieces stay circular
    { id: 'board-grid', rect: { x: 0.3102, y: 0.12, w: 0.3797, h: 0.75 }, z: 2, grid: { rows: 10, cols: 9, lines: true, dots: false },
      children: [
        { id: 'cells', rect: { x: 0, y: 0, w: 1, h: 1 }, z: 2, source: { kind: 'cells' }, layout: { type: 'grid' }, item: { shape: 'cell' } },
        { id: 'pieces', rect: { x: 0, y: 0, w: 1, h: 1 }, z: 3, source: { kind: 'table' }, layout: { type: 'free', xField: 'x', yField: 'y', center: true }, item: { shape: 'circle', w: 0.074, h: 0.077 } },
      ] },
  ] } },
  connect4: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.012, w: 0.96, h: 0.075 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    // 7×6 grid: cell 112.5px → 787.5×675 px
    { id: 'board-grid', rect: { x: 0.2539, y: 0.12, w: 0.4922, h: 0.75 }, z: 2, grid: { rows: 6, cols: 7, lines: true, dots: false, edges: true },
      children: [
        { id: 'cells', rect: { x: 0, y: 0, w: 1, h: 1 }, z: 2, source: { kind: 'cells' }, layout: { type: 'grid' }, item: { shape: 'cell' } },
        { id: 'pieces', rect: { x: 0, y: 0, w: 1, h: 1 }, z: 3, source: { kind: 'table' }, layout: { type: 'free', xField: 'x', yField: 'y', center: true }, item: { shape: 'circle', w: 0.105, h: 0.1067 } },
      ] },
  ] } },
  // ---- card games: 1600×900; big hand fans at the bottom, table in the middle ----
  blackjack: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.012, w: 0.96, h: 0.07 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'dealer', rect: { x: 0.26, y: 0.14, w: 0.48, h: 0.34 }, z: 2, source: { kind: 'table' }, layout: { type: 'row', gap: 0.12 }, item: { shape: 'card', w: 0.17, h: 0.80 } },
    { id: 'others', rect: { x: 0.10, y: 0.10, w: 0.80, h: 0.16 }, z: 2.2, source: { kind: 'seat', seat: 'other', zone: 'hand' }, layout: { type: 'perSeat' }, item: { shape: 'card', faceDown: true, w: 0.10, h: 0.92 } },
    { id: 'my-hand', rect: { x: 0.14, y: 0.55, w: 0.72, h: 0.38 }, z: 3, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'row', gap: 0.12 }, item: { shape: 'card', w: 0.20, h: 0.80 } },
  ] } },
  uno: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.012, w: 0.96, h: 0.07 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'pile', rect: { x: 0.40, y: 0.13, w: 0.20, h: 0.36 }, z: 2, source: { kind: 'table' }, layout: { type: 'stack', overlap: 0.5 }, item: { shape: 'card', w: 0.55, h: 0.90 } },
    { id: 'others', rect: { x: 0.04, y: 0.12, w: 0.32, h: 0.20 }, z: 2.5, source: { kind: 'seat', seat: 'other', zone: 'hand' }, layout: { type: 'perSeat' }, item: { shape: 'card', faceDown: true, w: 0.24, h: 0.85 } },
    { id: 'my-hand', rect: { x: 0.04, y: 0.54, w: 0.92, h: 0.42 }, z: 3, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'fan', arc: 12 }, item: { shape: 'card', w: 0.085, h: 0.76 } },
  ] } },
  gofish: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.012, w: 0.96, h: 0.07 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'others', rect: { x: 0.04, y: 0.12, w: 0.40, h: 0.22 }, z: 2, source: { kind: 'seat', seat: 'other', zone: 'hand' }, layout: { type: 'perSeat' }, item: { shape: 'card', faceDown: true, w: 0.16, h: 0.85 } },
    { id: 'my-hand', rect: { x: 0.04, y: 0.46, w: 0.92, h: 0.44 }, z: 3, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'fan', arc: 10 }, item: { shape: 'card', w: 0.095, h: 0.80 } },
  ] } },
  loveletter: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.012, w: 0.96, h: 0.07 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'table', rect: { x: 0.30, y: 0.14, w: 0.40, h: 0.32 }, z: 2, source: { kind: 'table' }, layout: { type: 'row', gap: 0.15 }, item: { shape: 'card', w: 0.20, h: 0.80 } },
    { id: 'others', rect: { x: 0.20, y: 0.48, w: 0.60, h: 0.21 }, z: 2.5, source: { kind: 'seat', seat: 'other', zone: 'hand' }, layout: { type: 'perSeat' }, item: { shape: 'card', faceDown: true, w: 0.16, h: 0.98 } },
    { id: 'my-hand', rect: { x: 0.24, y: 0.68, w: 0.52, h: 0.28 }, z: 3, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'row', gap: 0.15 }, item: { shape: 'card', w: 0.22, h: 0.85 } },
  ] } },
  doudizhu: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.012, w: 0.96, h: 0.07 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'bottom', rect: { x: 0.32, y: 0.11, w: 0.36, h: 0.24 }, z: 2, source: { kind: 'table' }, layout: { type: 'row', gap: 0.15 }, item: { shape: 'card', w: 0.20, h: 0.80 } },
    { id: 'my-hand', rect: { x: 0.03, y: 0.42, w: 0.94, h: 0.52 }, z: 3, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'fan', arc: 7 }, item: { shape: 'card', w: 0.062, h: 0.74 } },
  ] } },
  holdem: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.012, w: 0.96, h: 0.07 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'community', rect: { x: 0.22, y: 0.14, w: 0.56, h: 0.30 }, z: 2, source: { kind: 'table' }, layout: { type: 'row', gap: 0.10 }, item: { shape: 'card', w: 0.16, h: 0.80 } },
    { id: 'others', rect: { x: 0.06, y: 0.48, w: 0.30, h: 0.18 }, z: 2.5, source: { kind: 'seat', seat: 'other', zone: 'hand' }, layout: { type: 'row', gap: 0.08 }, item: { shape: 'card', faceDown: true, w: 0.30, h: 0.80 } },
    { id: 'my-hole', rect: { x: 0.40, y: 0.62, w: 0.30, h: 0.30 }, z: 3, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'row', gap: 0.15 }, item: { shape: 'card', w: 0.42, h: 0.88 } },
  ] } },
  werewolf: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.03, y: 0.10, w: 0.94, h: 0.14 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
  ] } },
  autochess: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.012, w: 0.96, h: 0.07 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'board', rect: { x: 0.06, y: 0.11, w: 0.88, h: 0.42 }, z: 2, source: { kind: 'allSeats', zone: '战场' }, layout: { type: 'grid', cols: 7, sortBy: [{ field: 'pos' }] }, item: { shape: 'card', w: 0.13, h: 0.46 } },
    { id: 'shop', rect: { x: 0.14, y: 0.58, w: 0.72, h: 0.36 }, z: 3, source: { kind: 'table' }, layout: { type: 'row', gap: 0.08 }, item: { shape: 'card', w: 0.17, h: 0.82 } },
  ] } },
  hearthstone: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.008, w: 0.96, h: 0.055 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'enemy-hand', rect: { x: 0.28, y: 0.075, w: 0.44, h: 0.11 }, z: 2, source: { kind: 'seat', seat: 'other', zone: 'hand' }, layout: { type: 'row' }, item: { shape: 'card', faceDown: true, w: 0.075, h: 0.85 } },
    { id: 'enemy-board', rect: { x: 0.14, y: 0.19, w: 0.72, h: 0.17 }, z: 2, source: { kind: 'seat', seat: 'other', zone: '随从' }, layout: { type: 'row', gap: 0.08 }, item: { shape: 'card', w: 0.12, h: 0.85 } },
    { id: 'my-board', rect: { x: 0.14, y: 0.42, w: 0.72, h: 0.17 }, z: 2, source: { kind: 'seat', seat: 'self', zone: '随从' }, layout: { type: 'row', gap: 0.08 }, item: { shape: 'card', w: 0.12, h: 0.85 } },
    { id: 'my-hero', rect: { x: 0.44, y: 0.62, w: 0.11, h: 0.13 }, z: 3, source: { kind: 'seat', seat: 'self', zone: '英雄' }, item: { shape: 'circle', w: 0.8, h: 0.85 } },
    { id: 'enemy-hero', rect: { x: 0.44, y: 0.085, w: 0.11, h: 0.13 }, z: 3, source: { kind: 'seat', seat: 'other', zone: '英雄' }, item: { shape: 'circle', w: 0.8, h: 0.85 } },
    { id: 'my-deck', rect: { x: 0.88, y: 0.62, w: 0.09, h: 0.13 }, z: 3, source: { kind: 'seat', seat: 'self', zone: '牌库' }, layout: { type: 'stack', overlap: 0.6 }, item: { shape: 'card', faceDown: true, w: 0.7, h: 0.85 } },
    { id: 'my-hand', rect: { x: 0.16, y: 0.76, w: 0.68, h: 0.22 }, z: 4, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'fan', arc: 12 }, item: { shape: 'card', w: 0.105, h: 0.86 } },
  ] } },
  sanguosha: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.012, w: 0.96, h: 0.09 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'others', rect: { x: 0.20, y: 0.13, w: 0.60, h: 0.18 }, z: 2.4, source: { kind: 'seat', seat: 'other', zone: 'hand' }, layout: { type: 'perSeat' }, item: { shape: 'card', faceDown: true, w: 0.10, h: 0.95 } },
    { id: 'my-equip', rect: { x: 0.72, y: 0.20, w: 0.26, h: 0.32 }, z: 2, source: { kind: 'seat', seat: 'self', zone: '装备' }, layout: { type: 'grid', cols: 2 }, item: { shape: 'card', w: 0.9, h: 0.46 } },
    { id: 'my-hand', rect: { x: 0.04, y: 0.52, w: 0.92, h: 0.44 }, z: 3, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'fan', arc: 10 }, item: { shape: 'card', w: 0.09, h: 0.80 } },
  ] } },
};

// ------------------------------------------------------------------ UNIFIED CARD TABLE
// One minimal, readable table for every card game (replaces the old "all seats in a top strip" screen):
//   · every player is an avatar seat card placed AROUND the table (opponent(s) at the top / left / right;
//     you at the bottom), with name, status, hand count and a turn marker;
//   · next to each opponent sits their LAST PLAY (the cards they just played, or "过"/"技能" text);
//   · the centre holds the game's shared area (discard pile / community cards / bottom cards);
//   · your own hand fans at the bottom.
const CARD_TABLE_GAMES = new Set(['blackjack', 'uno', 'gofish', 'loveletter', 'doudizhu', 'holdem', 'werewolf', 'autochess', 'hearthstone', 'sanguosha']);

/** Seat plate rect + last-play rect for the i-th OTHER player (0-based, clockwise from you). */
function otherSeatRects(n: number, i: number, side: 'other' | 'self'): { plate: Rect; play: Rect; backs?: Rect } | undefined {
  if (n <= 1) return undefined;
  // 2 players: opponent at the top centre
  if (n === 2) {
    if (side === 'other') return { plate: { x: 0.34, y: 0.025, w: 0.32, h: 0.085 }, play: { x: 0.20, y: 0.56, w: 0.42, h: 0.18 }, backs: { x: 0.68, y: 0.115, w: 0.24, h: 0.19 } };
    return undefined;
  }
  // 3 players: next player on the right, the other on the left
  if (n === 3) {
    const right = i === 0;
    if (right) return { plate: { x: 0.80, y: 0.33, w: 0.185, h: 0.085 }, play: { x: 0.79, y: 0.43, w: 0.20, h: 0.22 } };
    return { plate: { x: 0.015, y: 0.33, w: 0.185, h: 0.085 }, play: { x: 0.015, y: 0.43, w: 0.20, h: 0.22 } };
  }
  // 4 players: right, top, left; 5+: stack two per side + top
  if (i === 0) return { plate: { x: 0.80, y: 0.30, w: 0.185, h: 0.085 }, play: { x: 0.79, y: 0.40, w: 0.20, h: 0.20 } };
  if (i === 1) return { plate: { x: 0.38, y: 0.025, w: 0.24, h: 0.085 }, play: { x: 0.36, y: 0.55, w: 0.28, h: 0.18 } };
  if (i === 2) return { plate: { x: 0.015, y: 0.30, w: 0.185, h: 0.085 }, play: { x: 0.015, y: 0.40, w: 0.20, h: 0.20 } };
  return { plate: { x: 0.02 + ((i - 3) % 2) * 0.80, y: 0.10, w: 0.16, h: 0.07 }, play: { x: 0.02 + ((i - 3) % 2) * 0.80, y: 0.185, w: 0.17, h: 0.14 } };
}

export function unifiedCardLayout(gameId: string, seats = 2, you = 0): TableLayout {
  const base = GAME_TABLE_LAYOUTS[gameId];
  const children: Region[] = [];
  // keep the game's own centre / zone regions (table, bottom cards, pile, community, board, equipment…)
  const keepIds = new Set(['table', 'bottom', 'pile', 'dealer', 'community', 'my-board', 'enemy-board', 'shop', 'board']);
  const skipIds = new Set(['my-hand', 'others', 'my-hole', 'my-equip', 'enemy-hand', 'my-hero', 'enemy-hero', 'my-deck', 'seat-self', 'hand-self']);
  if (base) {
    for (const c of base.root.children ?? []) {
      const id = String(c.id ?? '');
      if (skipIds.has(id)) continue;
      if (keepIds.has(id) || /^zone-|^my-|^enemy-|^board-/.test(id)) children.push(c);
    }
  }
  if (!children.some((c) => c.id === 'table') && !base) {
    children.push({ id: 'table', rect: { x: 0.34, y: 0.17, w: 0.32, h: 0.30 }, z: 2, source: { kind: 'table' }, layout: { type: 'row', gap: 0.10 }, item: { shape: 'card', w: 0.32, h: 0.92 } });
  }
  // ---- opponents: avatar seat card + their last play (what they played / 不出) + hand backs in 2p ----
  const others: number[] = [];
  for (let k = 1; k < seats; k++) others.push((you + k) % seats);
  others.forEach((seat, i) => {
    const r = otherSeatRects(seats, i, 'other');
    if (!r) return;
    children.push({ id: `seat-${seat}`, rect: r.plate, z: 4, source: { kind: 'seatInfo', seat }, item: { shape: 'plate' } });
    // last play: horizontal overlapping row of the cards they just played (or a 不出 note chip)
    children.push({ id: `play-${seat}`, rect: r.play, z: 3.5, source: { kind: 'lastPlay', seat }, layout: { type: 'row', gap: 0.05 }, item: { shape: 'card', w: 0.26, h: 0.92 } });
    if (seats === 2 && r.backs) children.push({ id: `backs-${seat}`, rect: r.backs, z: 3, source: { kind: 'seat', seat, zone: 'hand' }, layout: { type: 'row', gap: 0.06 }, item: { shape: 'card', faceDown: true, w: 0.30, h: 0.92 } });
  });
  // ---- my hand: 三国杀-style horizontal row at the bottom; cards keep their size and overlap ----
  const handH = 0.25;
  children.push({
    id: 'my-hand', rect: { x: 0.04, y: 1 - handH - 0.02, w: 0.92, h: handH }, z: 5,
    source: { kind: 'seat', seat: 'self', zone: 'hand' },
    layout: { type: 'row', gap: 0.12 },
    // w is relative to the region width; h=0.94 → card height 0.94*handH*900px; aspect-fit keeps 0.70
    item: { shape: 'card', w: 0.22, h: 0.94 },
  });
  // my avatar compact plate top-left
  children.push({ id: 'seat-self', rect: { x: 0.015, y: 0.02, w: 0.185, h: 0.085 }, z: 4.5, source: { kind: 'seatInfo', seat: you }, item: { shape: 'plate' } });
  return { design: base?.design ?? { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children } };
}

/** Resolve the TableLayout for a game: explicit GAME_TABLE_LAYOUTS, else the simple-dsl conversion. */
export function tableLayoutFor(gameId: string, seats?: number, you?: number): TableLayout {
  if (CARD_TABLE_GAMES.has(gameId) && seats !== undefined) return unifiedCardLayout(gameId, seats, you ?? 0);
  return GAME_TABLE_LAYOUTS[gameId] ?? tableLayoutFromSimple(gameId);
}
