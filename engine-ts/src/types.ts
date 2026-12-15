// Core math + shared types for the TS engine.

export interface Vec2 { x: number; y: number; }
export interface Size { w: number; h: number; }
export interface Rect { x: number; y: number; w: number; h: number; }

export const v2 = (x = 0, y = 0): Vec2 => ({ x, y });

export function clamp(n: number, lo: number, hi: number): number {
  return n < lo ? lo : n > hi ? hi : n;
}
export function lerp(a: number, b: number, t: number): number { return a + (b - a) * t; }
export function dist(a: Vec2, b: Vec2): number { return Math.hypot(a.x - b.x, a.y - b.y); }
export function pointInRect(px: number, py: number, r: Rect): boolean {
  return px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
}
export function pointInCircle(px: number, py: number, cx: number, cy: number, radius: number): boolean {
  const dx = px - cx, dy = py - cy;
  return dx * dx + dy * dy <= radius * radius;
}

/** Easing functions shared by tweens and animation helpers. */
export const Ease = {
  linear: (t: number) => t,
  inQuad: (t: number) => t * t,
  outQuad: (t: number) => 1 - (1 - t) * (1 - t),
  inOutQuad: (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  outCubic: (t: number) => 1 - Math.pow(1 - t, 3),
  outBack: (t: number) => {
    const c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  },
} as const;
export type EaseFn = (t: number) => number;
