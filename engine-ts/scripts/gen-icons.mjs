#!/usr/bin/env node
// Generate PWA icons (192, 512, maskable 512) without any binary image tools: draw with pngjs.
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { PNG } = require('pngjs');
const out = process.argv[2] || '.';
mkdirSync(out, { recursive: true });
const BG = [0xE0, 0x7A, 0x5F], FG = [0xFF, 0xFD, 0xF7], INK = [0xB0, 0x5A, 0x44];
function make(size, maskable) {
  const png = new PNG({ width: size, height: size });
  const put = (x, y, c, a = 1) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (size * y + x) * 4;
    png.data[i] = Math.round(png.data[i] * (1 - a) + c[0] * a);
    png.data[i + 1] = Math.round(png.data[i + 1] * (1 - a) + c[1] * a);
    png.data[i + 2] = Math.round(png.data[i + 2] * (1 - a) + c[2] * a);
    png.data[i + 3] = 255;
  };
  const insideRound = (x, y, x0, y0, w, h, r) => {
    const cx = Math.min(Math.max(x, x0 + r), x0 + w - r), cy = Math.min(Math.max(y, y0 + r), y0 + h - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r || (x >= x0 && x <= x0 + w && y >= y0 && y <= y0 + h && ((x >= x0 + r && x <= x0 + w - r) || (y >= y0 + r && y <= y0 + h - r) || ((x - cx) ** 2 + (y - cy) ** 2 <= r * r)));
  };
  const pad = maskable ? size * 0.16 : 0;
  const R = maskable ? 0 : size * 0.22;
  // background rounded square (or full-bleed for maskable)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let ok;
    if (maskable) ok = true;
    else ok = insideRound(x + 0.5, y + 0.5, 0, 0, size, size, R);
    if (ok) put(x, y, BG, 1);
  }
  // two overlapping cards
  const S = size - pad * 2, ox = pad, oy = pad;
  const card = (x0, y0, w, h, rot, fill, stroke) => {
    const cx = x0 + w / 2, cy = y0 + h / 2;
    const cos = Math.cos(rot), sin = Math.sin(rot);
    for (let y = oy; y < oy + S; y++) for (let x = ox; x < ox + S; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      const rx = dx * cos + dy * sin, ry = -dx * sin + dy * cos;
      if (Math.abs(rx) <= w / 2 && Math.abs(ry) <= h / 2) {
        const r = Math.min(w, h) * 0.12;
        const ax = Math.abs(rx), ay = Math.abs(ry);
        const rr = insideRound(ax, ay, 0, 0, w / 2, h / 2, r) && (ax <= w / 2 && ay <= h / 2);
        if (!rr) continue;
        const edge = ax > w / 2 - stroke || ay > h / 2 - stroke;
        put(x, y, edge ? INK : fill, 0.97);
      }
    }
  };
  const cw = S * 0.40, ch = S * 0.58;
  card(ox + S * 0.20, oy + S * 0.24, cw, ch, -0.20, [0xF6, 0xE7, 0xDF], S * 0.018);
  card(ox + S * 0.42, oy + S * 0.22, cw, ch, 0.16, FG, S * 0.018);
  // heart-ish diamond on the front card
  const hx = ox + S * 0.62, hy = oy + S * 0.51, hs = S * 0.07;
  for (let y = -hs * 1.4; y <= hs * 1.4; y += 0.6) for (let x = -hs * 1.4; x <= hs * 1.4; x += 0.6) {
    if (Math.abs(x) / hs + Math.abs(y) / hs <= 1.25) put(Math.round(hx + x), Math.round(hy + y), BG, 0.95);
  }
  writeFileSync(`${out}/icon-${maskable ? 'maskable-512' : size}.png`, PNG.sync.write(png));
  console.log('wrote', `${out}/icon-${maskable ? 'maskable-512' : size}.png`);
}
make(192, false); make(512, false); make(512, true);
// apple touch icon 180
make(180, false);
