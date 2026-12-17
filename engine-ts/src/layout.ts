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
import type { GameView, CardView } from './cardengine/games/module.js';
import { layoutFor } from './presentation.js';

export interface Rect { x: number; y: number; w: number; h: number }
export type RegionSource =
  | { kind: 'table' }
  | { kind: 'seat'; seat: 'self' | 'each' | 'other' | number; zone?: string }
  | { kind: 'allSeats'; zone: string }
  | { kind: 'seatInfo'; seat: 'each' | 'self' };
export interface RegionLayout {
  type: 'row' | 'grid' | 'fan' | 'stack' | 'free' | 'ring';
  gap?: number;
  cols?: number;
  arc?: number;
  overlap?: number;
  radius?: number;
  /** sort the objects in this region by numeric/string fields (e.g. pos for a positional board) */
  sortBy?: { field: string; dir?: 'asc' | 'desc' }[];
  /** free layout: data fields used for x / y / z (normalized to the region) */
  xField?: string; yField?: string; zField?: string;
}
export interface ItemStyle {
  shape?: 'card' | 'rect' | 'roundRect' | 'circle' | 'capsule' | 'polygon' | 'plate';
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
  children?: Region[];
}
export interface TableLayout { design: { w: number; h: number }; root: Region }

export interface SolvedItem {
  uid: number;
  kind: 'card' | 'plate';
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
  data?: Record<string, unknown>;
}
export interface SolvedRegion { id: string; label?: string; x: number; y: number; w: number; h: number; z: number }
export interface SolvedTable { design: { w: number; h: number }; regions: SolvedRegion[]; items: SolvedItem[] }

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

function collectSource(view: GameView, src: RegionSource | undefined): { seat?: number; zone: string; cards: (CardView & { faceDown?: boolean })[]; plate?: { name: string; status: string[] } }[] {
  if (!src) return [];
  if (src.kind === 'table') return [{ zone: 'table', cards: (view.table ?? []) as CardView[] }];
  if (src.kind === 'seatInfo') {
    const seats = src.seat === 'self' ? view.seats.filter((s) => s.seat === view.you) : view.seats;
    return seats.map((s) => ({ seat: s.seat, zone: 'info', cards: [], plate: { name: s.name, status: s.status } }));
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
      // opponent's hidden hand: synthesize card backs from handCount (no faces leaked)
      if (cards.length === 0 && s.seat !== view.you && s.handCount > 0) {
        const backs: (CardView & { faceDown?: boolean })[] = [];
        for (let i = 0; i < Math.min(s.handCount, 12); i++) backs.push({ uid: -1000 - s.seat * 100 - i, name: '?', faceDown: true });
        return { seat: s.seat, zone, cards: backs };
      }
      return { seat: s.seat, zone, cards };
    }
    return { seat: s.seat, zone, cards: (s.zones?.[zone] ?? []).slice() };
  });
}

/** Solve a table layout against a view. Pure function: same inputs -> same output. */
export function solveTable(view: GameView, layout: TableLayout): SolvedTable {
  const regions: SolvedRegion[] = [];
  const items: SolvedItem[] = [];
  let autoZ = 0;

  function placeCards(cards: (CardView & { faceDown?: boolean })[], seat: number | undefined, zone: string,
    rAbs: Rect, regionZ: number, lay: RegionLayout | undefined, style: ItemStyle | undefined, design?: { w: number; h: number }) {
    let list: (Record<string, unknown> & { __card: CardView & { faceDown?: boolean } })[] = cards.map((c) => ({ ...(c as unknown as Record<string, unknown>), __card: c as CardView & { faceDown?: boolean } }));
    list = sortItems(list, lay?.sortBy);
    const n = list.length;
    if (n === 0) return;
    const type = lay?.type ?? 'row';
    const shape = style?.shape ?? 'card';
    // LOCAL coordinates (0..1 inside the region), later scaled by the region's absolute rect.
    // local item size defaults: 1/n wide row, full height.
    const defW = Math.min(1 / n, style?.w ?? 0.16);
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
        const Wpx = rAbs.w * (design?.w ?? 1600), Hpx = rAbs.h * (design?.h ?? 900);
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
        lx = data[xf] !== undefined ? num(data[xf]) : i * lw;
        ly = data[yf] !== undefined ? num(data[yf]) : 0;
      } else if (type === 'ring') {
        lw = style?.w ?? 0.12; lh = style?.h ?? 0.2;
        const ang = -Math.PI / 2 + (i / n) * Math.PI * 2;
        lx = 0.5 + Math.cos(ang) * 0.38 - lw / 2; ly = 0.5 + Math.sin(ang) * 0.38 - lh / 2;
      } else { // row
        lw = defW; lh = defH;
        const total = Math.min(1, n * lw + Math.max(0, n - 1) * gap * lw);
        lx = (1 - total) / 2 + i * (lw + gap * lw); ly = (1 - lh) / 2;
      }
      // absolute (scaled into the region rect)
      let x = rAbs.x + lx * rAbs.w, y = rAbs.y + ly * rAbs.h, w = lw * rAbs.w, h = lh * rAbs.h;
      // Keep cards from distorting: in design pixels a card is ~0.70 aspect (w/h). Fit the longer side
      // and keep the centre, so a card is never stretched into a tall/squat rectangle by its region.
      if (shape === 'card') {
        const dw = design?.w ?? 1600, dh = design?.h ?? 900;
        const pxW = w * dw, pxH = h * dh; const target = 0.70;
        let nW = pxW, nH = pxH;
        if (pxH > 0) nW = pxH * target;
        if (nW > pxW) { nW = pxW; nH = pxW / target; }
        if (nH > pxH) { nH = pxH; nW = pxH * target; }
        const cx = x + w / 2, cy = y + h / 2;
        w = nW / dw; h = nH / dh; x = cx - w / 2; y = cy - h / 2;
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
        seat, zone, shape, x, y, w, h, z, faceDown, ...(rot !== undefined ? { rotate: rot } : {}), ...(rotPivot ? { pivot: rotPivot } : {}),
        data: c as Record<string, unknown>,
      });
    }
  }

  function walk(region: Region, parentAbs: Rect, parentZ: number) {
    const rAbs: Rect = { x: parentAbs.x + region.rect.x * parentAbs.w, y: parentAbs.y + region.rect.y * parentAbs.h, w: region.rect.w * parentAbs.w, h: region.rect.h * parentAbs.h };
    const z = region.z ?? parentZ + (autoZ += 0.01);
    regions.push({ id: region.id ?? `r${regions.length}`, ...(region.label ? { label: region.label } : {}), ...rAbs, z });

    if (region.source) {
      const groups = collectSource(view, region.source);
      for (const g of groups) {
        if (g.plate) {
          // seat info plate (text), one per seat
          const gi = groups.indexOf(g);
          const sw = 1 / Math.max(1, groups.length);
          const px = rAbs.x + gi * sw * rAbs.w, py = rAbs.y;
          items.push({
            uid: -1, kind: 'plate', name: g.plate.name, text: `${g.plate.name}\n${g.plate.status.join(' · ')}`,
            seat: g.seat, zone: 'info', shape: 'plate', x: px, y: py, w: sw * rAbs.w * 0.96, h: rAbs.h, z: z + 0.001,
            faceDown: false,
          });
        } else {
          placeCards(g.cards, g.seat, g.zone, rAbs, z, region.layout, region.item, layout.design);
        }
      }
    }
    for (const c of region.children ?? []) walk(c, rAbs, z);
  }

  walk(layout.root, { x: 0, y: 0, w: 1, h: 1 }, 0);
  // normalize non-overlapping? no — z decides paint order
  items.sort((a, b) => a.z - b.z);
  return { design: layout.design, regions, items };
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
  blackjack: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.01, w: 0.96, h: 0.06 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'dealer', rect: { x: 0.30, y: 0.12, w: 0.40, h: 0.24 }, z: 2, source: { kind: 'table' }, layout: { type: 'row', gap: 0.15 }, item: { shape: 'card', w: 0.14, h: 0.85 } },
    { id: 'my-hand', rect: { x: 0.28, y: 0.56, w: 0.44, h: 0.28 }, z: 3, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'row', gap: 0.15 }, item: { shape: 'card', w: 0.14, h: 0.85 } },
  ] } },
  uno: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.01, w: 0.96, h: 0.06 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'pile', rect: { x: 0.38, y: 0.12, w: 0.24, h: 0.26 }, z: 2, source: { kind: 'table' }, layout: { type: 'stack', overlap: 0.5 }, item: { shape: 'card', w: 0.45, h: 0.85 } },
    { id: 'others', rect: { x: 0.05, y: 0.22, w: 0.28, h: 0.14 }, z: 2.5, source: { kind: 'seat', seat: 'other', zone: 'hand' }, layout: { type: 'row' }, item: { shape: 'card', faceDown: true } },
    { id: 'my-hand', rect: { x: 0.08, y: 0.58, w: 0.84, h: 0.30 }, z: 3, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'fan', arc: 16 }, item: { shape: 'card', w: 0.10, h: 0.85 } },
  ] } },
  gofish: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.01, w: 0.96, h: 0.06 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'my-hand', rect: { x: 0.10, y: 0.50, w: 0.80, h: 0.34 }, z: 3, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'fan', arc: 14 }, item: { shape: 'card', w: 0.12, h: 0.85 } },
  ] } },
  loveletter: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.01, w: 0.96, h: 0.06 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'table', rect: { x: 0.25, y: 0.14, w: 0.50, h: 0.22 }, z: 2, source: { kind: 'table' }, layout: { type: 'row', gap: 0.15 }, item: { shape: 'card', w: 0.14, h: 0.85 } },
    { id: 'my-hand', rect: { x: 0.28, y: 0.52, w: 0.44, h: 0.30 }, z: 3, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'row', gap: 0.15 }, item: { shape: 'card', w: 0.14, h: 0.85 } },
  ] } },
  doudizhu: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.01, w: 0.96, h: 0.06 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'bottom', rect: { x: 0.32, y: 0.10, w: 0.36, h: 0.18 }, z: 2, source: { kind: 'table' }, layout: { type: 'row', gap: 0.15 }, item: { shape: 'card', w: 0.20, h: 0.85 } },
    { id: 'my-hand', rect: { x: 0.06, y: 0.56, w: 0.88, h: 0.34 }, z: 3, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'fan', arc: 10 }, item: { shape: 'card', w: 0.062, h: 0.85 } },
  ] } },
  holdem: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.01, w: 0.96, h: 0.06 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'community', rect: { x: 0.25, y: 0.16, w: 0.50, h: 0.20 }, z: 2, source: { kind: 'table' }, layout: { type: 'row', gap: 0.12 }, item: { shape: 'card', w: 0.16, h: 0.85 } },
    { id: 'my-hole', rect: { x: 0.40, y: 0.48, w: 0.20, h: 0.24 }, z: 3, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'row', gap: 0.15 }, item: { shape: 'card', w: 0.42, h: 0.9 } },
  ] } },
  werewolf: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.01, w: 0.96, h: 0.12 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
  ] } },
  autochess: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.01, w: 0.96, h: 0.06 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'board', rect: { x: 0.10, y: 0.12, w: 0.80, h: 0.44 }, z: 2, source: { kind: 'allSeats', zone: '战场' }, layout: { type: 'grid', cols: 7, sortBy: [{ field: 'pos' }] }, item: { shape: 'card', w: 0.13, h: 0.46 } },
    { id: 'shop', rect: { x: 0.20, y: 0.66, w: 0.60, h: 0.28 }, z: 3, source: { kind: 'table' }, layout: { type: 'row', gap: 0.10 }, item: { shape: 'card', w: 0.17, h: 0.85 } },
  ] } },
  hearthstone: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.005, w: 0.96, h: 0.05 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'enemy-hand', rect: { x: 0.30, y: 0.06, w: 0.40, h: 0.07 }, z: 2, source: { kind: 'seat', seat: 'other', zone: 'hand' }, layout: { type: 'row' }, item: { shape: 'card', faceDown: true, w: 0.08, h: 0.85 } },
    { id: 'enemy-board', rect: { x: 0.18, y: 0.15, w: 0.64, h: 0.17 }, z: 2, source: { kind: 'seat', seat: 'other', zone: '随从' }, layout: { type: 'row', gap: 0.10 }, item: { shape: 'card', w: 0.12, h: 0.85 } },
    { id: 'my-board', rect: { x: 0.18, y: 0.42, w: 0.64, h: 0.17 }, z: 2, source: { kind: 'seat', seat: 'self', zone: '随从' }, layout: { type: 'row', gap: 0.10 }, item: { shape: 'card', w: 0.12, h: 0.85 } },
    { id: 'my-hero', rect: { x: 0.44, y: 0.62, w: 0.12, h: 0.14 }, z: 3, source: { kind: 'seat', seat: 'self', zone: '英雄' }, item: { shape: 'circle', w: 0.8, h: 0.85 } },
    { id: 'enemy-hero', rect: { x: 0.44, y: 0.08, w: 0.12, h: 0.14 }, z: 3, source: { kind: 'seat', seat: 'other', zone: '英雄' }, item: { shape: 'circle', w: 0.8, h: 0.85 } },
    { id: 'my-deck', rect: { x: 0.88, y: 0.62, w: 0.09, h: 0.14 }, z: 3, source: { kind: 'seat', seat: 'self', zone: '牌库' }, layout: { type: 'stack', overlap: 0.6 }, item: { shape: 'card', faceDown: true, w: 0.7, h: 0.85 } },
    { id: 'my-hand', rect: { x: 0.20, y: 0.78, w: 0.60, h: 0.19 }, z: 4, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'fan', arc: 14 }, item: { shape: 'card', w: 0.11, h: 0.85 } },
  ] } },
  sanguosha: { design: { w: 1600, h: 900 }, root: { id: 'root', rect: { x: 0, y: 0, w: 1, h: 1 }, children: [
    { id: 'seats', rect: { x: 0.02, y: 0.01, w: 0.96, h: 0.08 }, z: 1, source: { kind: 'seatInfo', seat: 'each' }, item: { shape: 'plate' } },
    { id: 'my-equip', rect: { x: 0.72, y: 0.30, w: 0.26, h: 0.26 }, z: 2, source: { kind: 'seat', seat: 'self', zone: '装备' }, layout: { type: 'grid', cols: 2 }, item: { shape: 'card', w: 0.9, h: 0.48 } },
    { id: 'my-hand', rect: { x: 0.08, y: 0.60, w: 0.84, h: 0.36 }, z: 3, source: { kind: 'seat', seat: 'self', zone: 'hand' }, layout: { type: 'fan', arc: 12 }, item: { shape: 'card', w: 0.09, h: 0.85 } },
  ] } },
};

/** Resolve the TableLayout for a game: explicit GAME_TABLE_LAYOUTS, else the simple-dsl conversion. */
export function tableLayoutFor(gameId: string): TableLayout {
  return GAME_TABLE_LAYOUTS[gameId] ?? tableLayoutFromSimple(gameId);
}
