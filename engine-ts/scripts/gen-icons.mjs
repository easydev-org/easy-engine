#!/usr/bin/env node
// Generate PWA icons (180, 192, 512 + maskable 512) with 4× supersampling for clean edges, using pngjs.
// Design: Chogan warm coral tile with two overlapping playing cards and a heart pip (matches icon.svg).
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { PNG } = require('pngjs');
const out = process.argv[2] || '.';
mkdirSync(out, { recursive: true });
const C = (r,g,b) => [r/255, g/255, b/255];
const BG = C(0xE0, 0x7A, 0x5F), BG2 = C(0xC9, 0x64, 0x4A), FG = C(0xFF, 0xFD, 0xF7), BACK = C(0xF6, 0xE7, 0xDF), INK = C(0xB0, 0x5A, 0x44), WHITE = C(0xFF, 0xFF, 0xFF);
const clamp01 = (v) => Math.max(0, Math.min(1, v));
function insideRound(x, y, x0, y0, w, h, r) {
  const cx = Math.min(Math.max(x, x0 + r), x0 + w - r), cy = Math.min(Math.max(y, y0 + r), y0 + h - r);
  return (x >= x0 && x <= x0 + w && y >= y0 && y <= y0 + h) && ((Math.abs(x - cx) <= 0 || Math.abs(y - cy) <= 0) ? true : (x - cx) ** 2 + (y - cy) ** 2 <= r * r) && true;
}
// signed distance helpers in unit space (0..1)
function sdRoundRect(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - (hw - r), dy = Math.abs(py - cy) - (hh - r);
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}
// heart: classic implicit curve (x^2 + y^2 - 1)^3 - x^2 y^3 <= 0 (y up), antialiased via gradient
function heartInside(px, py, cx, cy, s) {
  const x = (px - cx) / s, y = -(py - cy) / s;
  const f = (a, b) => Math.pow(a * a + b * b - 1, 3) - a * a * b * b * b;
  return f(x, y);
}
function rot(px, py, cx, cy, a) { const dx = px - cx, dy = py - cy, c = Math.cos(a), s = Math.sin(a); return [cx + dx * c - dy * s, cy + dx * s + dy * c]; }
function make(size, maskable) {
  const SS = 4, W = size * SS;
  const png = new PNG({ width: size, height: size });
  const acc = new Float32Array(size * size * 4);
  const pad = maskable ? size * 0.18 : 0;        // safe zone for maskable
  const u = (v) => pad + v * (size - 2 * pad);   // map 0..1 design space into the inner area
  const sample = (x, y) => { // x,y in final pixel coords -> [r,g,b,a] 0..1
    const cx = (x + 0.5) / size, cy = (y + 0.5) / size;
    // design-space coords (0..1 within the icon body)
    const dx = (x - pad) / (size - 2 * pad), dy = (y - pad) / (size - 2 * pad);
    let r = 0, g = 0, b = 0, a = 0;
    const over = (col, al) => { if (al <= 0) return; r = col[0] * al + r * (1 - al); g = col[1] * al + g * (1 - al); b = col[2] * al + b * (1 - al); a = al + a * (1 - al); };
    // rounded tile (full bleed for maskable)
    if (maskable) over(BG, 1);
    else {
      const d = sdRoundRect(cx, cy, 0.5, 0.5, 0.5, 0.5, 0.22);
      const al = clamp01(0.5 - d * size * 0.5);
      over(BG, al);
    }
    // subtle top-left highlight
    over(WHITE, 0.06 * clamp01(1 - Math.hypot(dx - 0.2, dy - 0.15) * 1.2));
    // back card (tilted -13°, left)
    {
      const [px, py] = rot(dx, dy, 0.31, 0.47, 13 * Math.PI / 180);
      const d = sdRoundRect(px, py, 0.31, 0.47, 0.15, 0.245, 0.032);
      const edge = Math.abs(d + 0.011) < 0.011;
      if (d < 0) over(edge ? INK : BACK, 0.98);
    }
    // front card (tilted +8°, right of centre)
    {
      const [px, py] = rot(dx, dy, 0.46, 0.44, -8 * Math.PI / 180);
      const d = sdRoundRect(px, py, 0.46, 0.44, 0.15, 0.245, 0.032);
      const edge = d > -0.013;
      if (d < 0) over(edge ? INK : FG, 0.99);
      // heart pip on the front card
      const [hx, hy] = rot(dx, dy, 0.46, 0.44, -8 * Math.PI / 180);
      const hv = heartInside(hx, hy, 0.46, 0.445, 0.11);
      const hg = (heartInside(hx + 0.0015, hy, 0.46, 0.445, 0.11) - hv) / 0.0015;
      const hw = Math.abs(hg) * 0.0022;
      const ha = clamp01(0.5 - hv / Math.max(1e-6, hw * 2));
      if (ha > 0) over(BG2, ha * 0.96);
    }
    // chess pawn (classic silhouette: head ball + collar + flared body + base) bottom-right
    {
      const pcx = 0.76, pby = 0.86;
      const [px, py] = [dx, dy];
      // head
      const head = Math.hypot(px - pcx, py - (pby - 0.38)) - 0.08;
      // neck/collar
      const collar = sdRoundRect(px, py, pcx, pby - 0.275, 0.115, 0.032, 0.028);
      // body (tapered: wide base, narrow top)
      const t = clamp01((pby - 0.03 - py) / 0.25); // 0 at bottom, 1 at top
      const halfW = 0.05 + (0.125 - 0.05) * (1 - t);
      const body = Math.max(Math.abs(px - pcx) - halfW, Math.max(py - (pby - 0.03), (pby - 0.29) - py));
      // base
      const base = sdRoundRect(px, py, pcx, pby - 0.015, 0.18, 0.042, 0.028);
      const d = Math.min(head, collar, body, base);
      const rim = 0.010;
      if (d < rim) {
        const al = clamp01((rim - d) / 0.006);
        // white piece with dark outline
        if (d > -0.012) over(INK, al);
        else over(FG, al);
        // inner shade line for the collar
        if (Math.abs(py - (pby - 0.275)) < 0.007 && Math.abs(px - pcx) < 0.088) over(INK, 0.75 * al);
      }
    }
    // small round stone (black/white go stone) bottom-left
    {
      const sx = 0.20, sy = 0.84, sr = 0.072;
      const d = Math.hypot(dx - sx, dy - sy) - sr;
      if (d < 0.008) {
        const al = clamp01((0.008 - d) / 0.006);
        if (d > -0.010) over(INK, al);
        else over(BACK, al);
        // glossy highlight
        const hl = Math.hypot(dx - (sx - sr * 0.32), dy - (sy - sr * 0.34)) - sr * 0.24;
        if (hl < 0) over(WHITE, 0.75);
      }
    }
    return [r, g, b, a];
  };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const c = sample(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS);
      r += c[0]; g += c[1]; b += c[2]; a += c[3];
    }
    const n = SS * SS; r /= n; g /= n; b /= n; a /= n; // r,g,b are premultiplied 0..1, a = coverage
    const i = (size * y + x) * 4;
    png.data[i] = Math.round((a > 1e-6 ? r / a : 0) * 255);
    png.data[i + 1] = Math.round((a > 1e-6 ? g / a : 0) * 255);
    png.data[i + 2] = Math.round((a > 1e-6 ? b / a : 0) * 255);
    png.data[i + 3] = Math.round(Math.min(1, a) * 255);
  }
  const name = `${out}/icon-${maskable ? 'maskable-512' : size}.png`;
  writeFileSync(name, PNG.sync.write(png));
  console.log('wrote', name);
}
make(192, false); make(512, false); make(512, true); make(180, false);
