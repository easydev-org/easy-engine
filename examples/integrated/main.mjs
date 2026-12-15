// Collaborative editor with a real CRDT (Yjs). The scene text lives in a Y.Text; two editors can
// type at once and Yjs merges the edits (no last-write-wins clobbering). A tiny WebSocket relay
// (yjs-server.cjs) fans updates out. The world reloads from the merged text.
//
// Protocol (matches yjs-server.cjs): binary frames, [0x00 | full state] on connect,
// [0x01 | update] for incremental updates (both directions).
import * as PIXI from 'pixi.js';
import { miniWasi } from './wasi-mini.mjs';
import * as Y from './vendor/yjs.js';

const params = new URLSearchParams(location.search);
const WS_URL = params.get('ws') || 'wss://8091--easy-yjs.sandbox.10.199.64.20.nip.io';

const W = 640, H = 480;
let app, ex, instRef = {}, sprites = new Map();
let atlasTex = null, frames = {};

const ydoc = new Y.Doc();
const ytext = ydoc.getText('scene');
let applyingRemote = false;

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

const keys = { left:false, right:false, up:false, down:false, action:false };
function bindInput() {
  const map = { ArrowLeft:'left', a:'left', A:'left', ArrowRight:'right', d:'right', D:'right',
                ArrowUp:'up', w:'up', W:'up', ArrowDown:'down', s:'down', S:'down', ' ':'action' };
  addEventListener('keydown', (e) => { if (document.activeElement === srcEl) return; const k = map[e.key]; if (k) { keys[k] = true; e.preventDefault(); } });
  addEventListener('keyup', (e) => { const k = map[e.key]; if (k) { keys[k] = false; e.preventDefault(); } });
}

let count = 0, framesN = 0, last = performance.now(), acc = 0;
const entityPos = []; // {x,y,w,h,name} refreshed each frame for hit-testing
let selected = -1;
const FIXED = 1 / 60;

function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  acc += dt;
  ex.set_input(keys.left, keys.right, keys.up, keys.down, keys.action);
  while (acc >= FIXED) { ex.tick(FIXED); acc -= FIXED; }
  for (let i = 0; i < count; i++) {
    let d = sprites.get(i);
    if (!d) {
      const len = Number(ex.body_tex(i));
      let texName = '';
      if (len > 0) { const p = Number(ex.tex_ptr()); texName = new TextDecoder().decode(new Uint8Array(ex.memory.buffer, p, len)); }
      d = makeDisplay(texName); sprites.set(i, d); app.stage.addChild(d.disp);
    }
    const w = ex.body_w(i), h = ex.body_h(i);
    if (d.isSprite) { d.disp.width = w; d.disp.height = h; d.disp.visible = w > 0.5; }
    else { d.disp.clear(); if (w > 0.5) d.disp.rect(-w/2, -h/2, w, h).fill(ex.body_tint(i) >>> 0); }
    d.disp.x = ex.body_x(i); d.disp.y = ex.body_y(i);
    const e = entityPos[i] || (entityPos[i] = {});
    e.x = ex.body_x(i); e.y = ex.body_y(i); e.w = w; e.h = h;
  }
  framesN++;
  statEl.textContent = `frames=${framesN} entities=${count} peers=${peers}`;
  window.__track = window.__track || {}; window.__track.frames = framesN;
  requestAnimationFrame(frame);
}

function rebuildSprites() {
  for (const [, d] of sprites) { app.stage.removeChild(d.disp); d.disp.destroy(); }
  sprites.clear();
}

function applyScene(text) {
  const n = writeAndLoad(text);
  if (n < 0) { statusEl.className = 'err'; statusEl.textContent = 'load error (check Lua)'; window.__lastLoad = { ok:false, count:0 }; return; }
  count = n; rebuildSprites();
  statusEl.className = ''; statusEl.textContent = `loaded ${count} entities`;
  window.__lastLoad = { ok: true, count };
}

// --- Yjs <-> textarea binding ---
let peers = 0;
function bindYjs() {
  // textarea -> Y.Text (as a diff: replace whole text; Yjs diffs internally)
  srcEl.addEventListener('input', () => {
    if (applyingRemote) return;
    // Apply a minimal diff (common prefix/suffix) so concurrent edits merge instead of clobbering.
    const prev = ytext.toString();
    const next = srcEl.value;
    let pre = 0;
    const maxPre = Math.min(prev.length, next.length);
    while (pre < maxPre && prev[pre] === next[pre]) pre++;
    let suf = 0;
    const maxSuf = Math.min(prev.length - pre, next.length - pre);
    while (suf < maxSuf && prev[prev.length - 1 - suf] === next[next.length - 1 - suf]) suf++;
    const delCount = prev.length - pre - suf;
    const insText = next.slice(pre, next.length - suf);
    ydoc.transact(() => {
      if (delCount > 0) ytext.delete(pre, delCount);
      if (insText.length > 0) ytext.insert(pre, insText);
    }, 'local');
  });
  // Y.Text -> textarea + world (on any change, local or remote)
  ytext.observe((_, origin) => {
    applyingRemote = true;
    const t = ytext.toString();
    if (srcEl.value !== t) {
      const pos = srcEl.selectionStart;
      srcEl.value = t;
      srcEl.selectionStart = srcEl.selectionEnd = Math.min(pos, t.length);
    }
    applyingRemote = false;
    applyScene(t);
    window.__doc = { len: t.length, peers };
  });
}

function connectWs() {
  let sock;
  try { sock = new WebSocket(WS_URL); } catch (e) { window.__wsError = String(e); return; }
  sock.binaryType = 'arraybuffer';
  sock.onopen = () => { peers = 1; window.__wsOpen = true; };
  sock.onclose = () => { peers = 0; window.__wsOpen = false; };
  sock.onerror = () => { window.__wsError = true; };
  sock.onmessage = (ev) => {
    const buf = new Uint8Array(ev.data);
    if (buf.length < 1) return;
    const kind = buf[0]; const payload = buf.subarray(1);
    if (kind === 0x00) { Y.applyUpdate(ydoc, payload); }        // full state
    else if (kind === 0x01) { Y.applyUpdate(ydoc, payload); }   // incremental
  };
  // broadcast our local updates
  ydoc.on('update', (update, origin) => {
    if (origin === 'remote' || sock.readyState !== 1) return;
    const frame = new Uint8Array(1 + update.length);
    frame[0] = 0x01; frame.set(update, 1);
    sock.send(frame);
  });
  window.__ws = sock;
}

// ---- selection & inspector ----
function entityJson(i) {
  const n = Number(ex.entity_json(i));
  if (n === 0) return null;
  const p = Number(ex.tex_ptr());
  return JSON.parse(new TextDecoder().decode(new Uint8Array(ex.memory.buffer, p, n)));
}

function selectEntity(i) {
  selected = i;
  const panel = document.getElementById('inspector');
  if (i < 0 || i >= count) { panel.innerHTML = '<div class="muted">click an object on the canvas</div>'; return; }
  const j = entityJson(i);
  if (!j) { panel.innerHTML = '<div class="muted">no data</div>'; return; }
  const comps = Object.entries(j.components).map(([k, v]) => {
    const fields = Object.entries(v).map(([fk, fv]) => `<span class="k">${fk}</span>=<span class="v">${JSON.stringify(fv)}</span>`).join(' ');
    return `<div class="comp"><div class="cname">${k}</div><div class="cfields">${fields || '<span class="muted">(empty)</span>'}</div></div>`;
  }).join('');
  panel.innerHTML = `<div class="entname">#${j.id} ${j.name}</div>${comps}`;
  window.__selected = j;
}

function pickEntity(clientX, clientY) {
  // convert canvas client coords to world coords (canvas is at top-left of #stage)
  const rect = app.canvas.getBoundingClientRect();
  const sx = (clientX - rect.left) * (W / rect.width);
  const sy = (clientY - rect.top) * (H / rect.height);
  // topmost (last drawn) within its half-size box
  for (let i = entityPos.length - 1; i >= 0; i--) {
    const e = entityPos[i]; if (!e) continue;
    if (Math.abs(sx - e.x) <= e.w / 2 && Math.abs(sy - e.y) <= e.h / 2) return i;
  }
  return -1;
}

function bindPick() {
  app.canvas.addEventListener('click', (ev) => {
    const i = pickEntity(ev.clientX, ev.clientY);
    selectEntity(i);
  });
}

// ---- new entity: append an entity(...) line to the scene text (goes through CRDT) ----
function newEntity(kind) {
  const presets = {
    player: `  entity("player2", { Transform = { x = 120, y = 120 }, Sprite = { texture = "hero", w = 40, h = 40 }, Body = { radius = 20, tag = "player", dynamic = true }, PlayerController = {} })`,
    coin:   `  entity("coin", { Transform = { x = 260, y = 120 }, Sprite = { texture = "coin", w = 28, h = 28 }, Body = { radius = 14, tag = "coin", dynamic = false }, Script = { update = [[ if touching(e, "player") then set_scale(e, 0) end ]] } })`,
    crate:  `  entity("crate", { Transform = { x = 380, y = 160 }, Sprite = { texture = "crate", w = 64, h = 64 }, Body = { radius = 40, tag = "wall", dynamic = false, solid = true } })`,
  };
  const line = (presets[kind] || presets.coin) + '\n';
  // insert just before the final "end)" of the scene body
  let t = ytext.toString();
  const idx = t.lastIndexOf('end)');
  if (idx >= 0) { ydoc.transact(() => ytext.insert(idx, line), 'local'); }
  else { ydoc.transact(() => ytext.insert(t.length, line), 'local'); }
  statusEl.textContent = 'added ' + kind;
}

async function run() {
  await bootPixi();
  await loadAtlas();
  await instantiate();
  bindYjs();
  bindInput();
  connectWs();
  // seed: if Y.Text empty after a moment, load the shipped scene; else apply current
  setTimeout(() => {
    if (ytext.length === 0) {
      fetch('./level1.scene').then(r => r.text()).then(t => {
        ydoc.transact(() => ytext.insert(0, t), 'local');
      }).catch(() => {});
    } else {
      srcEl.value = ytext.toString();
      applyScene(srcEl.value);
    }
  }, 600);

  bindPick();
  document.getElementById('reload').addEventListener('click', () => applyScene(srcEl.value));
  document.querySelectorAll('[data-new]').forEach(b => b.addEventListener('click', () => newEntity(b.dataset.new)));
  selectEntity(-1);
  requestAnimationFrame(frame);
  window.__ex = ex;
  window.__editor = { ready: true, atlasFrames: Object.keys(frames) };
}

run();
