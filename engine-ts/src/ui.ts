// Layout helpers: rows/columns, anchoring, centring, responsive spacing. Pure functions that return
// positions; the game uses them to place entities. Keeps card-games' hand/board arrangement terse.
import type { Rect } from './types.js';

export interface RowOptions {
  n: number;
  /** total available width for the row */
  width: number;
  /** item width */
  itemW: number;
  /** gap between items */
  gap?: number;
  /** centre X of the row */
  centerX: number;
  /** top Y */
  y: number;
  /** shrink item width to fit if it overflows (default true) */
  shrink?: boolean;
  /** minimum item width when shrinking */
  minItemW?: number;
}

/** Lay out `n` items in a row; returns each item's centre-x and the (possibly shrunk) item width. */
export function layoutRow(o: RowOptions): { xs: number[]; itemW: number } {
  const gap = o.gap ?? 8;
  let itemW = o.itemW;
  const fit = o.width;
  if (o.shrink !== false && o.n * itemW + (o.n - 1) * gap > fit) {
    itemW = Math.max(o.minItemW ?? 24, (fit - (o.n - 1) * gap) / Math.max(1, o.n));
  }
  const total = o.n * itemW + (o.n - 1) * gap;
  const startX = o.centerX - total / 2 + itemW / 2;
  const xs: number[] = [];
  for (let i = 0; i < o.n; i++) xs.push(startX + i * (itemW + gap));
  return { xs, itemW };
}

/** Split a rect into `n` equal columns; returns each column's rect. */
export function columns(r: Rect, n: number, gap = 0): Rect[] {
  const w = (r.w - (n - 1) * gap) / n;
  const out: Rect[] = [];
  for (let i = 0; i < n; i++) out.push({ x: r.x + i * (w + gap), y: r.y, w, h: r.h });
  return out;
}

/** Position a box anchored at a point: anchor 0=left/top, 0.5=centre, 1=right/bottom. */
export function anchored(
  cx: number, cy: number, w: number, h: number, ax: number, ay: number,
): Rect {
  return { x: cx - w * ax, y: cy - h * ay, w, h };
}

/** Inside a rect with padding. */
export function inset(r: Rect, p: number): Rect {
  return { x: r.x + p, y: r.y + p, w: r.w - 2 * p, h: r.h - 2 * p };
}
