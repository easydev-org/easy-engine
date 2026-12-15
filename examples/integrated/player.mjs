// Standalone player (web release build): loads game.json (a {scripts, scene} package), runs the
// wasm engine, renders with PixiJS, shows a HUD (score, coins remaining), and handles win + restart.
// No editor. This is what a published web game ships.
import * as PIXI from 'pixi.js';
import { miniWasi } from './wasi-mini.mjs';

const W = 640, H = 480;
let app, ex, instRef = {}, sprites = new Map(), textSprites = new Map();
let atlasTex = null, framesMap = {};
let count = 0, framesN = 0, last = 0, acc = 0;
let gameData = null;
let won = false;
const FIXED = 1 / 60;
const keys = { left:false, right:false, up:false, down:false, action:false };


// --- tiny WebAudio SFX (synthesized so no audio assets are required; a real build maps names->files) ---
let audioCtx = null;
function ensureAudio() { if (!audioCtx) { try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch {} } }
const SFX = { coin: [880, 0.08], hit: [160, 0.12], jump: [520, 0.09] };
function playSound(name) {
  ensureAudio(); if (!audioCtx) return;
  const [freq, dur] = SFX[name] || [440, 0.08];
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.frequency.value = freq; o.type = 'square';
  g.gain.value = 0.05; o.connect(g); g.connect(audioCtx.destination);
  const t = audioCtx.currentTime; o.start(t); g.gain.setValueAtTime(0.05, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur); o.stop(t + dur);
}

async function bootPixi() {
  app = new PIXI.Application();
  await app.init({ width: W, height: H, background: '#0b0e11', antialias: true });
  document.getElementById('stage').appendChild(app.canvas);
  app.stage.sortableChildren = true;
}
async function loadAtlas() {
  try {
    const meta = await (await fetch('./assets/atlas.json')).json();
    framesMap = meta.frames || {};
    atlasTex = await PIXI.Assets.load('./assets/' + meta.image);
  } catch (e) { console.warn('atlas load failed', e); }
}
async function instantiate() {
  const bytes = await (await fetch('./integrated.wasm')).arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: miniWasi(instRef) });
  instRef.instance = instance; ex = instance.exports;
  if (ex._initialize) ex._initialize();
}
function loadScene() {
  const pkg = JSON.stringify(gameData);
  const bytes = new TextEncoder().encode(pkg);
  const pages = Math.ceil(bytes.length / 65536) + 1;
  ex.memory.grow(pages);
  const base = ex.memory.buffer.byteLength - pages * 65536;
  new Uint8Array(ex.memory.buffer).set(bytes, base);
  const n = Number(ex.load_scene_json(base, bytes.length));
  count = n < 0 ? 0 : n; if (ex.tilemap_count) buildTilemaps(); rebuildSprites();
}
function makeDisplay(texName) {
  const f = framesMap[texName];
  if (atlasTex && f) {
    const tex = new PIXI.Texture({ source: atlasTex.source, frame: new PIXI.Rectangle(f.x, f.y, f.w, f.h) });
    const s = new PIXI.Sprite(tex); s.anchor.set(0.5);
    return { disp: s, isSprite: true };
  }
  return { disp: new PIXI.Graphics(), isSprite: false };
}
// tile id -> atlas frame name, per tilemap (from its "tileset" map). Tiles render as sprites.
let tileLayers = [];
function buildTilemaps() {
  for (const l of tileLayers) { app.stage.removeChild(l); l.destroy({children:true}); }
  tileLayers = [];
  const n = ex.tilemap_count ? Number(ex.tilemap_count()) : 0;
  const tms = (gameData && gameData.scene && gameData.scene.tilemaps) || [];
  for (let t = 0; t < n; t++) {
    const cols = Number(ex.tilemap_cols(t)), rows = Number(ex.tilemap_rows(t));
    const ts = Number(ex.tilemap_tile(t));
    const ox = Number(ex.tilemap_origin_x(t)), oy = Number(ex.tilemap_origin_y(t));
    const tileset = (tms[t] && tms[t].tileset) || {};
    const layer = new PIXI.Container();
    layer.zIndex = (tms[t] && tms[t].z) ?? -100; // behind entities by default
    for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
      const id = Number(ex.tilemap_at(t, cx, cy));
      if (!id) continue;
      const frameName = tileset[String(id)] || tileset[id];
      const f = framesMap[frameName];
      const x = ox + cx * ts + ts / 2, y = oy + cy * ts + ts / 2;
      if (atlasTex && f) {
        const tex = new PIXI.Texture({ source: atlasTex.source, frame: new PIXI.Rectangle(f.x, f.y, f.w, f.h) });
        const sp = new PIXI.Sprite(tex); sp.anchor.set(0.5); sp.width = ts; sp.height = ts; sp.x = x; sp.y = y;
        layer.addChild(sp);
      } else {
        const g = new PIXI.Graphics(); g.rect(-ts/2, -ts/2, ts, ts).fill(id === 1 ? 0x3a3f4b : 0x222833);
        g.x = x; g.y = y; layer.addChild(g);
      }
    }
    app.stage.addChild(layer); tileLayers.push(layer);
  }
}

function rebuildSprites() {
  for (const [, d] of sprites) { app.stage.removeChild(d.disp); d.disp.destroy(); }
  sprites.clear();
}
function stateI64(key) {
  const b = new TextEncoder().encode(key);
  const pages = 1; ex.memory.grow(pages);
  const base = ex.memory.buffer.byteLength - pages * 65536;
  new Uint8Array(ex.memory.buffer).set(b, base);
  return Number(ex.state_i64(base, b.length));
}
function countTag(tag) {
  const b = new TextEncoder().encode(tag);
  const pages = 1; ex.memory.grow(pages);
  const base = ex.memory.buffer.byteLength - pages * 65536;
  new Uint8Array(ex.memory.buffer).set(b, base);
  return Number(ex.count_tag(base, b.length));
}
function bindInput() {
  const map = { ArrowLeft:'left', a:'left', A:'left', ArrowRight:'right', d:'right', D:'right',
                ArrowUp:'up', w:'up', W:'up', ArrowDown:'down', s:'down', S:'down', ' ':'action' };
  addEventListener('keydown', (e) => { ensureAudio(); if (audioCtx && audioCtx.state==='suspended') audioCtx.resume(); const k = map[e.key]; if (k) { keys[k] = true; e.preventDefault(); } });
  addEventListener('keyup', (e) => { const k = map[e.key]; if (k) { keys[k] = false; e.preventDefault(); } });
}
function hud() {
  const score = stateI64('score');
  const left = countTag('coin');
  document.getElementById('score').textContent = `Score: ${score}`;
  document.getElementById('left').textContent = `Coins left: ${left}`;
  if (!won && left === 0 && gameData && gameData.scene && gameData.scene.entities.some(e => e.from === 'Coin')) {
    won = true;
    document.getElementById('banner').style.display = 'flex';
  }
}
function frame(now) {
  if (!last) last = now;
  const dt = Math.min((now - last) / 1000, 0.1); last = now;
  acc += dt;
  ex.set_input(keys.left, keys.right, keys.up, keys.down, keys.action);
  while (acc >= FIXED) { ex.tick(FIXED); acc -= FIXED; }
  // play any sounds queued this frame by scripts (play_sound), then clear
  if (ex.sound_count) {
    const n = Number(ex.sound_count());
    for (let i = 0; i < n; i++) {
      const l = Number(ex.sound_name(i));
      const p = Number(ex.tex_ptr());
      playSound(new TextDecoder().decode(new Uint8Array(ex.memory.buffer, p, l)));
    }
    if (n > 0) ex.clear_sounds();
  }
  const liveCount = Number(ex.body_count()); // re-read each frame so dynamically spawned entities render
  for (let i = 0; i < liveCount; i++) {
    if (!Number(ex.entity_alive(i))) { const dd = sprites.get(i); if (dd) dd.disp.visible = false; continue; }
    if (ex.has_sprite && !Number(ex.has_sprite(i))) { const dd = sprites.get(i); if (dd) dd.disp.visible = false; continue; }
    let d = sprites.get(i);
    if (!d) {
      const len = Number(ex.body_tex(i));
      let texName = '';
      if (len > 0) { const p = Number(ex.tex_ptr()); texName = new TextDecoder().decode(new Uint8Array(ex.memory.buffer, p, len)); }
      // animated: frames[name_N] exists -> append current frame index
      const fr = Number(ex.body_frame(i));
      if ((framesMap[texName] && framesMap[texName].strip > 1) || framesMap[texName + '_0']) texName = texName + '_' + fr;
      d = makeDisplay(texName); sprites.set(i, d); app.stage.addChild(d.disp);
    }
    const w = ex.body_w(i), h = ex.body_h(i);
    if (d.isSprite) { d.disp.width = w; d.disp.height = h; d.disp.visible = w > 0.5; }
    else {
      d.disp.clear();
      if (w > 0.5) {
        const tint = ex.body_tint(i) >>> 0;
        const rad = ex.body_radius ? Number(ex.body_radius(i)) : 0;
        if (rad > 0 && Math.abs(w - h) < 1.5 && rad >= w/2 - 0.5) {
          d.disp.circle(0, 0, w/2).fill({ color: tint, alpha: 1 });
        } else if (rad > 0) {
          d.disp.roundRect(-w/2, -h/2, w, h, rad).fill({ color: tint, alpha: 1 });
        } else {
          d.disp.rect(-w/2, -h/2, w, h).fill({ color: tint, alpha: 1 });
        }
      }
    }
    if (ex.body_alpha) d.disp.alpha = Number(ex.body_alpha(i));
    if (ex.body_rot) d.disp.rotation = Number(ex.body_rot(i));
    d.disp.x = ex.body_x(i) - (ex.camera_x?ex.camera_x():0); d.disp.y = ex.body_y(i) - (ex.camera_y?ex.camera_y():0);
    d.disp.zIndex = ex.body_z ? ex.body_z(i) : 0;
  }
  // move tile layers with the camera
  if (tileLayers.length) {
    const cx = ex.camera_x ? ex.camera_x() : 0, cy = ex.camera_y ? ex.camera_y() : 0;
    for (const l of tileLayers) { l.x = -cx; l.y = -cy; }
  }
  // draw text labels (cards, stats, HUD). Lazily create a PIXI.Text per entity that has text.
  for (let i = 0; i < liveCount; i++) {
    const has = ex.has_text ? Number(ex.has_text(i)) : 0;
    let t = textSprites.get(i);
    if (!has) { if (t) { t.visible = false; } continue; }
    const len = Number(ex.text_of(i));
    const ptr = Number(ex.tex_ptr());
    const content = len ? new TextDecoder().decode(new Uint8Array(ex.memory.buffer, ptr, len)) : "";
    if (!t) {
      t = new PIXI.Text(content, { fontFamily: "DejaVu Sans, sans-serif", fontSize: 14, fill: 0xffffff });
      t.anchor.set(0.5);
      textSprites.set(i, t); app.stage.addChild(t);
    }
    if (t.text !== content) t.text = content;
    t.style.fontSize = Number(ex.text_size(i));
    t.style.fill = Number(ex.text_color(i)) >>> 0;
    t.anchor.set(Number(ex.text_anchor_x(i)), Number(ex.text_anchor_y(i)));
    t.zIndex = ex.text_z ? ex.text_z(i) : 1;
    t.x = ex.body_x(i) - (ex.camera_x ? ex.camera_x() : 0);
    t.y = ex.body_y(i) - (ex.camera_y ? ex.camera_y() : 0);
    t.alpha = ex.text_alpha ? Number(ex.text_alpha(i)) : 1;
    t.visible = true;
  }
  framesN++;
  if (framesN % 6 === 0) hud();
  requestAnimationFrame(frame);
}

async function restart() {
  won = false;
  document.getElementById('banner').style.display = 'none';
  loadScene();
}

// Network client (server-authoritative): receive JSON state -> wasm.set_data; send moves.
function connectGame(url) {
  let sock;
  try { sock = new WebSocket(url); } catch (e) { return; }
  sock.onopen = () => { window.__netOpen = true; };
  sock.onclose = () => { window.__netOpen = false; };
  sock.onerror = () => { window.__netError = true; };
  sock.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'state' && ex.set_data) {
        const setD = (k, v) => {
          const kb = new TextEncoder().encode(k), vb = new TextEncoder().encode(v);
          const pg = Math.ceil((kb.length + vb.length + 64) / 65536) + 1;
          ex.memory.grow(pg);
          const base = ex.memory.buffer.byteLength - pg * 65536;
          new Uint8Array(ex.memory.buffer).set(kb, base);
          new Uint8Array(ex.memory.buffer).set(vb, base + kb.length);
          ex.set_data(base, kb.length, base + kb.length, vb.length);
        };
        setD('board', JSON.stringify(msg.board || []));
        setD('hand', JSON.stringify(msg.hand || []));
        setD('score', String(msg.score || 0));
        setD('turn', String(msg.turn || 0));
        window.__net = { board: msg.board, hand: msg.hand, score: msg.score, turn: msg.turn };
        window.__lastState = msg;
      }
    } catch {}
  };
  window.__net = window.__net || {};
  window.__net.send = (m) => { if (sock.readyState === 1) sock.send(JSON.stringify(m)); };
}

async function run() {
  await bootPixi();
  await loadAtlas();
  await instantiate();
  const gameFile = new URLSearchParams(location.search).get('game') || 'game.json';
  gameData = await (await fetch('./' + gameFile)).json();
  const srv = new URLSearchParams(location.search).get('server');
  if (srv) connectGame(srv);
  bindInput();
  // pointer: map a click to world coords and push to wasm for hit-testing this frame
  const toWorld = (ev) => {
    const r = app.canvas.getBoundingClientRect();
    return [ (ev.clientX - r.left) * (640 / r.width) + (ex.camera_x ? ex.camera_x() : 0),
             (ev.clientY - r.top) * (480 / r.height) + (ex.camera_y ? ex.camera_y() : 0) ];
  };
  let downXY = null;
  app.canvas.addEventListener('pointerdown', (ev) => {
    const [wx, wy] = toWorld(ev); downXY = [wx, wy];
    if (ex.set_pointer) ex.set_pointer(wx, wy, true, false, true);
  });
  app.canvas.addEventListener('pointermove', (ev) => {
    if (!ex.set_pointer) return;
    const [wx, wy] = toWorld(ev);
    // keep `pressed` true while the button is held so scripts can drag
    const pressed = downXY !== null;
    ex.set_pointer(wx, wy, false, false, pressed);
  });
  const release = (ev) => {
    if (!ex.set_pointer) return;
    let wx, wy;
    if (ev && ev.clientX !== undefined) { [wx, wy] = toWorld(ev); }
    else if (downXY) { [wx, wy] = downXY; } else { wx = wy = 0; }
    ex.set_pointer(wx, wy, false, true, false);
    downXY = null;
  };
  app.canvas.addEventListener('pointerup', release);
  app.canvas.addEventListener('pointerupoutside', release);
  app.canvas.addEventListener('pointercancel', release);
  document.getElementById('again').addEventListener('click', restart);
  loadScene();
  hud();
  requestAnimationFrame(frame);
  window.__ex = ex; window.__stage = app.stage; window.__PIXI = PIXI;
  window.__game = { get score() { return stateI64('score'); }, get coins() { return countTag('coin'); }, restart, get won() { return won; }, get playerX() { return ex.body_x(0); }, get playerY() { return ex.body_y(0); } };
}
run();
