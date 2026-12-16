// Core math + shared types for the TS engine.
export const v2 = (x = 0, y = 0) => ({ x, y });
export function clamp(n, lo, hi) {
    return n < lo ? lo : n > hi ? hi : n;
}
export function lerp(a, b, t) { return a + (b - a) * t; }
export function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
export function pointInRect(px, py, r) {
    return px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
}
export function pointInCircle(px, py, cx, cy, radius) {
    const dx = px - cx, dy = py - cy;
    return dx * dx + dy * dy <= radius * radius;
}
/** Easing functions shared by tweens and animation helpers. */
export const Ease = {
    linear: (t) => t,
    inQuad: (t) => t * t,
    outQuad: (t) => 1 - (1 - t) * (1 - t),
    inOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
    outCubic: (t) => 1 - Math.pow(1 - t, 3),
    outBack: (t) => {
        const c1 = 1.70158, c3 = c1 + 1;
        return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    },
};
//# sourceMappingURL=types.js.map