// Zero-dependency sprite atlas generator: writes atlas.png (a few colored cells with distinct
// shapes) + atlas.json (frame rects). Rust/Dட்டSL reference textures by name; the JS renderer maps
// name -> frame from atlas.json. This is the asset pipeline: art is a real PNG, not runtime color.
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');

const OUT = process.argv[2] || path.join(__dirname, 'assets');
fs.mkdirSync(OUT, { recursive: true });

// atlas layout: 2 rows of 64x64 cells
const CELL = 64;
const COLS = 4, ROWS = 3;
const W = CELL * COLS, H = CELL * ROWS;
const rgba = Buffer.alloc(W * H * 4, 0);

function px(x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 4;
  rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a;
}

const frames = {}; // name -> {x,y,w,h}

// draw a filled rounded-ish square with a darker border, given cell (cx,cy) and color
function drawCell(name, cx, cy, [r, g, b], shape) {
  const ox = cx * CELL, oy = cy * CELL;
  for (let y = 0; y < CELL; y++) {
    for (let x = 0; x < CELL; x++) {
      let inside = true, border = false;
      if (shape === 'circle') {
        const dx = x - CELL / 2 + 0.5, dy = y - CELL / 2 + 0.5;
        const d = Math.hypot(dx, dy);
        inside = d <= CELL / 2 - 3;
        border = inside && d > CELL / 2 - 7;
      } else if (shape === 'diamond') {
        const dx = Math.abs(x - CELL / 2 + 0.5), dy = Math.abs(y - CELL / 2 + 0.5);
        const d = dx + dy;
        inside = d <= CELL / 2 - 2;
        border = inside && d > CELL / 2 - 7;
      } else { // square
        inside = x >= 4 && x < CELL - 4 && y >= 4 && y < CELL - 4;
        border = inside && (x < 9 || x >= CELL - 9 || y < 9 || y >= CELL - 9);
      }
      if (inside) {
        const f = border ? 0.55 : 1.0;
        px(ox + x, oy + y, Math.round(r * f), Math.round(g * f), Math.round(b * f), 255);
      } else {
        px(ox + x, oy + y, 0, 0, 0, 0);
      }
    }
  }
  frames[name] = { x: ox, y: oy, w: CELL, h: CELL };
}

drawCell('hero', 0, 0, [0xff, 0x5a, 0x5f], 'circle');   // red circle
drawCell('coin', 1, 0, [0xff, 0xd7, 0x40], 'circle');    // gold circle
drawCell('gem', 2, 0, [0x5f, 0x8f, 0xff], 'diamond');    // blue diamond
drawCell('crate', 3, 0, [0x9a, 0x6b, 0x3f], 'square');   // brown box
drawCell('slime', 0, 1, [0x5a, 0xd7, 0x8f], 'circle');   // green circle
drawCell('spike', 1, 1, [0xff, 0x8a, 0x40], 'diamond');  // orange diamond
// animated "sparkle": 4 frames at row 2 col 0..3 (a diamond that grows/shrinks)
const sparkle_colors = [[0xff,0xe0,0x60],[0xff,0xf0,0x90],[0xff,0xe0,0x60],[0xff,0xc0,0x30]];
for (let f = 0; f < 4; f++) {
  drawCell('sparkle_' + f, f, 2, sparkle_colors[f], 'diamond');
}
// also expose a 'sparkle' alias pointing at frame 0 (name used by scenes) + a strip record
frames['sparkle'] = { ...frames['sparkle_0'], strip: 4 };


// ---- minimal PNG writer (RGBA, filter 0 per scanline), zlib for IDAT ----
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const body = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8-bit RGBA
// raw scanlines with filter byte 0
const raw = Buffer.alloc((W * 4 + 1) * H);
for (let y = 0; y < H; y++) {
  raw[y * (W * 4 + 1)] = 0;
  rgba.copy(raw, y * (W * 4 + 1) + 1, y * W * 4, (y + 1) * W * 4);
}
const idat = zlib.deflateSync(raw, { level: 9 });
const png = Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
fs.writeFileSync(path.join(OUT, 'atlas.png'), png);
fs.writeFileSync(path.join(OUT, 'atlas.json'), JSON.stringify({ image: 'atlas.png', cell: CELL, frames }, null, 2));
console.log(`wrote ${path.join(OUT, 'atlas.png')} (${W}x${H}, ${png.length} bytes) with frames: ${Object.keys(frames).join(', ')}`);
