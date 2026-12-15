// Live scene editor with a collaborative document model:
//  - GET /doc  -> {version, text}: the authoritative scene (server-side document).
//  - POST /doc -> save edits; server bumps version and broadcasts.
//  - SSE /events -> when someone else edits, apply their text + reload the world.
// The phone and desktop are thin clients over the same HTTP/SSE contract. Last-write-wins per doc.
import * as PIXI from 'pixi.js';
import { miniWasi } from './wasi-mini.mjs';

const DOC = (location.search.match(/doc=([^&]+)/) || [])[1]
  ? decodeURIComponent(location.search.match(/doc=([^&]+)/)[1])
  : 'https://8090--easy-doc.sandbox.10.199.64.20.nip.io';

const W = 640, H = 480;
let app, ex, instRef = {}, sprites = new Map();
let atlasTex = null, frames = {};
let docVersion = 0;      // last version we synced from the server
let suppressEcho = false;

async function bootPixi() {
  app = new PIXI.Application();
  await app.init({ width: W, height: H, background: '#0b0e11', antialias: true });
  document.getElementById('stage').appendChild(app.canvas);
}

async function loadAtlas() {
  try {
    const meta = await (await fetch('./assets/atlas.json')).json();
    frames = meta.frames || {};
    atlasTex = await PIXI.Assets.load('./assets/' + meta.image);
  } catch (e) { console.warn('atlas load failed', e); }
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
  return Number(ex.load_scene(base, bytes.length));
}

function makeDisplay(texName) {
  const f = frames[texName];
  if (atlasTex && f) {
    const tex = new PIXI.Texture({ source: atlasTex.source, frame: new PIXI.Rectangle(f.x, f.y, f.w, f.h) });
    const s = new PIXI.Sprite(tex); s.anchor.set(0.5);
    return { disp: s, isSprite: true };
  }
  return { disp: new PIXI.Graphics(), isSprite: false };
}

const statEl = document.getElementById('stat');
const statusEl = document.getElementById('status');
const srcEl = document.getElementById('src');

let count = 0, framesN = 0, last = performance.now(), acc = 0;
const FIXED = 1 / 60;

function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  acc += dt;
  while (acc >= FIXED) { ex.tick(FIXED); acc -= FIXED; }
  for (let i = 0; i < count; i++) {
    let d = sprites.get(i);
    if (!d) {
      const len = Number(ex.body_tex(i));
      let texName = '';
      if (len > 0) { const p = Number(ex.tex_ptr()); texName = new TextDecoder().decode(new Uint8Array(ex.memory.buffer, p, len)); }
      d = makeDisplay(texName);
      sprites.set(i, d); app.stage.addChild(d.disp);
    }
    const w = ex.body_w(i), h = ex.body_h(i);
    if (d.isSprite) { d.disp.width = w; d.disp.height = h; }
    else { d.disp.clear(); d.disp.rect(-w / 2, -h / 2, w, h).fill(ex.body_tint(i) >>> 0); }
    d.disp.x = ex.body_x(i); d.disp.y = ex.body_y(i);
  }
  framesN++;
  statEl.textContent = `frames=${framesN} entities=${count} doc=v${docVersion}`;
  window.__track = window.__track || {}; window.__track.frames = framesN;
  requestAnimationFrame(frame);
}

function rebuildSprites() {
  for (const [, d] of sprites) { app.stage.removeChild(d.disp); d.disp.destroy(); }
  sprites.clear();
}

function applyScene(text, fromServer) {
  const n = writeAndLoad(text);
  if (n < 0) {
    statusEl.className = 'err'; statusEl.textContent = 'load error (check Lua syntax)';
    window.__lastLoad = { ok: false, count: 0 };
    return false;
  }
  count = n; rebuildSprites();
  statusEl.className = ''; statusEl.textContent = `loaded ${count} entities` + (fromServer ? ' (remote)' : '');
  window.__lastLoad = { ok: true, count };
  return true;
}

async function saveToServer() {
  try {
    const r = await fetch(DOC + '/doc', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: srcEl.value }),
    });
    const j = await r.json();
    docVersion = j.version;
  } catch (e) { console.warn('save failed (offline?)', e); }
}

function reload() {
  applyScene(srcEl.value, false);
  suppressEcho = true;
  saveToServer();
}

async function pullDoc() {
  try {
    const j = await (await fetch(DOC + '/doc')).json();
    docVersion = j.version;
    if (j.text && j.text !== srcEl.value) {
      srcEl.value = j.text;
      applyScene(j.text, true);
    }
    return true;
  } catch (e) { window.__docOffline = true; return false; }
}

function subscribe() {
  try {
    const es = new EventSource(DOC + '/events');
    es.onmessage = async (ev) => {
      const { version } = JSON.parse(ev.data);
      if (suppressEcho) { suppressEcho = false; docVersion = version; return; }
      if (version > docVersion) {
        docVersion = version;
        await pullDoc();
      }
    };
    window.__docStream = true;
  } catch (e) { console.warn('sse failed', e); }
}

async function run() {
  await bootPixi();
  await loadAtlas();
  await instantiate();
  const online = await pullDoc();
  if (!online) {
    try { srcEl.value = await (await fetch('./level1.scene')).text(); } catch { srcEl.value = '-- no scene'; }
    applyScene(srcEl.value, false);
  }
  document.getElementById('reload').addEventListener('click', reload);
  srcEl.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); reload(); }
  });
  if (online) subscribe();
  requestAnimationFrame(frame);
  window.__editor = { ready: true, reload, atlasFrames: Object.keys(frames), online };
  window.__doc = { online, version: docVersion };
}

run();
