// Accessibility utilities: WCAG 2.1 contrast math + touch-target sizing check. Pure and testable so the
// theme can be validated in unit tests, and the same thresholds reused by the e2e/DOM checks.

/** sRGB channel [0..255] -> linearized [0..1] per WCAG. */
export function srgbToLinear(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** Relative luminance of a 0xRRGGBB color per WCAG 2.1. */
export function relativeLuminance(rgb: number): number {
  const r = (rgb >> 16) & 0xff, g = (rgb >> 8) & 0xff, b = rgb & 0xff;
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

/** WCAG contrast ratio between two 0xRRGGBB colors (1..21). Order-independent. */
export function contrastRatio(a: number, b: number): number {
  const la = relativeLuminance(a), lb = relativeLuminance(b);
  const hi = Math.max(la, lb), lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** WCAG AA pass thresholds: 4.5 for normal text, 3.0 for large text (>=18.66px bold / 24px) / UI. */
export function meetsAA(fg: number, bg: number, largeText = false): boolean {
  return contrastRatio(fg, bg) >= (largeText ? 3.0 : 4.5);
}

/** Minimum comfortable touch target (px) — WCAG 2.5.5 / common mobile guidance is 44x44 CSS px. */
export const MIN_TOUCH_TARGET = 44;

/** Does a target of (w,h) meet the minimum touch size? */
export function meetsTouchTarget(w: number, h: number): boolean {
  return w >= MIN_TOUCH_TARGET && h >= MIN_TOUCH_TARGET;
}
