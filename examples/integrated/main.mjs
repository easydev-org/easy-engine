// Live scene editor: edit the .scene Lua text, Reload -> re-parse via the same wasm (load_scene
// resets the World and rebuilds the Lua VM), rebuild sprites, keep ticking. Phone-friendly: it is
// just a textarea + a button. This is the "edit on a phone" seed.
import * as PIXI from 'pixi.js';
import { miniWasi } from './wasi-mini.mjs';

const W = 640, H = 480;
let app, ex, instRef = {}, sprites = new Map();

async function bootPixi() {
  app = new PIXI.Application();
  await app.init({ width: W, height: H, background: '#0b0e11', antialias: true });
  document.getElementById('stage').appendChild(app.canvas);
}

async function instantiate() {
  const bytes = await (await fetch('./integrated.wasm')).arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: miniWasi(instRef) });
  instRef.instance = instance;
  ex = instance.exports;
  if (ex._initialize) ex._initialize();
}

function writeAndLoad(sceneText) {
  const bytes = new TextEncoder().encode(sceneText);
  const pages = Math.ceil(bytes.length / 65536) + 1;
  ex.memory.grow(pages);
  const base = ex.memory.buffer.byteLength - pages * 65536;
  new Uint8Array(ex.memory.buffer).set(bytes, base);
  return Number(ex.load_scene(base, bytes.length)); // entity count, or -1
}

function rebuildSprites(count) {
  for (const [, g] of sprites) { app.stage.removeChild(g); g.destroy(); }
  sprites.clear();
  for (let i = 0; i < count; i++) {
    const g = new PIXI.Graphics();
    sprites.set(i, g);
    app.stage.addChild(g);
  }
}

const statEl = document.getElementById('stat');
const statusEl = document.getElementById('status');
const srcEl = document.getElementById('src');

let count = 0, frames = 0, last = performance.now(), acc = 0;
const FIXED = 1 / 60;

function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  acc += dt;
  while (acc >= FIXED) { ex.tick(FIXED); acc -= FIXED; }
  for (let i = 0; i < count; i++) {
    const g = sprites.get(i);
    const w = ex.body_w(i), h = ex.body_h(i);
    g.clear();
    g.rect(-w / 2, -h / 2, w, h).fill(ex.body_tint(i) >>> 0);
    g.x = ex.body_x(i);
    g.y = ex.body_y(i);
  }
  frames++;
  statEl.textContent = `frames=${frames} entities=${count}`;
  if (window.__track) window.__track.frames = frames;
  requestAnimationFrame(frame);
}

function reload() {
  const text = srcEl.value;
  const n = writeAndLoad(text);
  if (n < 0) {
    statusEl.className = 'err';
    statusEl.textContent = 'load error (check Lua syntax)';
    window.__lastLoad = { ok: false, count: 0 };
    return;
  }
  count = n;
  rebuildSprites(count);
  statusEl.className = '';
  statusEl.textContent = `loaded ${count} entities`;
  window.__lastLoad = { ok: true, count };
  window.__track = window.__track || {};
  window.__track.loaded = count;
}

export async function run() {
  await bootPixi();
  await instantiate();
  // seed the editor with the shipped scene
  try { srcEl.value = await (await fetch('./level1.scene')).text(); } catch { srcEl.value = '-- no scene'; }
  document.getElementById('reload').addEventListener('click', reload);
  // Ctrl/Cmd+Enter also reloads
  srcEl.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); reload(); }
  });
  reload();
  requestAnimationFrame(frame);
  window.__editor = { ready: true, reload };
}

window.__boot = run;
run();
