// Real browser renderer + scripted world: load the integrated wasm (Rust core + Lua) with a minimal,
// non-blocking WASI import set, feed it a Lua script, tick on a fixed timestep, draw with PixiJS.
import * as PIXI from 'pixi.js';
import { miniWasi } from './wasi-mini.mjs';

const W = 640, H = 480;
let app;
const sprites = new Map();

async function bootPixi() {
  app = new PIXI.Application();
  await app.init({ width: W, height: H, background: '#0b0e11', antialias: true });
  document.body.appendChild(app.canvas);
}

const SCRIPT = `
-- gameplay logic, in Lua, running inside the Rust wasm
speed_boost = 0
function update(dt)
  speed_boost = speed_boost + dt * 20
  for i = 0, body_count() - 1 do
    set_vx(i, get_vx(i) + dt * speed_boost * 0.1)
  end
end
`;

export async function run() {
  await bootPixi();
  const wasmBytes = await (await fetch('./integrated.wasm')).arrayBuffer();
  const instRef = {};
  const imports = { wasi_snapshot_preview1: miniWasi(instRef) };
  const { instance } = await WebAssembly.instantiate(wasmBytes, imports);
  instRef.instance = instance;
  const ex = instance.exports;
  if (ex._initialize) ex._initialize();

  // copy the script into module memory and load it
  const bytes = new TextEncoder().encode(SCRIPT);
  const pages = Math.ceil(bytes.length / 65536) + 1;
  ex.memory.grow(pages);
  const base = ex.memory.buffer.byteLength - pages * 65536;
  new Uint8Array(ex.memory.buffer).set(bytes, base);
  const ok = ex.load_script(base, bytes.length);

  const outLen = Number(ex.out_len());
  const outPtr = Number(ex.out_ptr());
  const luaOut = outLen ? new TextDecoder().decode(new Uint8Array(ex.memory.buffer, outPtr, outLen)) : "";

  const count = Number(ex.body_count());
  for (let i = 0; i < count; i++) {
    const g = new PIXI.Graphics();
    sprites.set(i, g);
    app.stage.addChild(g);
  }

  let last = performance.now(), acc = 0, frames = 0;
  const FIXED = 1 / 60;
  function frame(now) {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    acc += dt;
    while (acc >= FIXED) { ex.tick(FIXED); acc -= FIXED; }
    for (let i = 0; i < count; i++) {
      const g = sprites.get(i);
      g.clear();
      g.rect(-16, -16, 32, 32).fill(ex.body_tint(i) >>> 0);
      g.x = ex.body_x(i);
      g.y = ex.body_y(i);
    }
    frames++;
    if (window.__hud) window.__hud.textContent =
      `frames=${frames} bodies=${count} script_ok=${Number(ok) === 0}`;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  window.__engine = { ready: true, scriptOk: Number(ok) === 0, count, wasm: true, luaOut };
}
