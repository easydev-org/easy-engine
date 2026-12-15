// Live scene editor: structured JSON scene + editable inspector, no collaboration.
// Each user edits their own local copy; the scene lives as a JS object, serialized to JSON and
// handed to the Rust wasm loader (load_scene_json). Field edits mutate the object and reload.
import * as PIXI from 'pixi.js';
import { miniWasi } from './wasi-mini.mjs';

const W = 640, H = 480;
let app, ex, instRef = {}, sprites = new Map();
let atlasTex = null, framesMap = {};

// The scene document (structured) + named scripts. This is the user's local copy.
let scene = null;         // { prefabs, entities }
let scripts = {};         // name -> lua source
let assetIds = [];        // manifest asset ids (for the Sprite texture picker)
let assets = {};          // full manifest (id -> descriptor) shipped in the package
// Undo/redo: snapshots of {scene, scripts} taken before each mutation.
const undoStack = [], redoStack = [];
function snapshot() { return JSON.stringify({ scene, scripts }); }
function pushHistory() { undoStack.push(snapshot()); if (undoStack.length > 100) undoStack.shift(); redoStack.length = 0; }
function restore(snap) { const o = JSON.parse(snap); scene = o.scene; scripts = o.scripts; loadScene(); syncTextarea(); selectEntity(selected); }
function undo() { if (!undoStack.length) return; redoStack.push(snapshot()); restore(undoStack.pop()); setStatus('undo'); }
function redo() { if (!redoStack.length) return; undoStack.push(snapshot()); restore(redoStack.pop()); setStatus('redo'); }
let entityPos = [];       // {x,y,w,h} for hit-testing
let selected = -1;
let count = 0, framesN = 0, last = 0, acc = 0;
const FIXED = 1 / 60;

const keys = { left:false, right:false, up:false, down:false, action:false };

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
  instRef.instance = instance;
  ex = instance.exports;
  if (ex._initialize) ex._initialize();
}

// Serialize the scene package (scripts + scene) into wasm memory and load it.
function loadScene() {
  const pkg = JSON.stringify({ scripts, scene, assets });
  const bytes = new TextEncoder().encode(pkg);
  const pages = Math.ceil(bytes.length / 65536) + 1;
  ex.memory.grow(pages);
  const base = ex.memory.buffer.byteLength - pages * 65536;
  new Uint8Array(ex.memory.buffer).set(bytes, base);
  const n = Number(ex.load_scene_json(base, bytes.length));
  if (n < 0) { setStatus('scene load error (bad JSON/script)', true); return -1; }
  count = n; rebuildSprites();
  setStatus(`loaded ${count} entities`);
  window.__lastLoad = { ok: true, count };
  return n;
}

function setStatus(t, err) {
  const s = document.getElementById('status');
  s.className = err ? 'err' : '';
  s.textContent = t;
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

function rebuildSprites() {
  for (const [, d] of sprites) { app.stage.removeChild(d.disp); d.disp.destroy(); }
  sprites.clear(); entityPos.length = 0;
}

// ---- per-frame render ----
function frame(now) {
  if (!last) last = now;
  const dt = Math.min((now - last) / 1000, 0.1); last = now;
  acc += dt;
  ex.set_input(keys.left, keys.right, keys.up, keys.down, keys.action);
  while (acc >= FIXED) { ex.tick(FIXED); acc -= FIXED; }
  for (let i = 0; i < count; i++) {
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
    else { d.disp.clear(); if (w > 0.5) d.disp.rect(-w/2, -h/2, w, h).fill(ex.body_tint(i) >>> 0); }
    d.disp.x = ex.body_x(i) - (ex.camera_x?ex.camera_x():0); d.disp.y = ex.body_y(i) - (ex.camera_y?ex.camera_y():0);
    d.disp.zIndex = ex.body_z ? ex.body_z(i) : 0;
    const e = entityPos[i] || (entityPos[i] = {});
    e.x = ex.body_x(i); e.y = ex.body_y(i); e.w = w; e.h = h;
  }
  framesN++;
  document.getElementById('stat').textContent = `frames=${framesN} entities=${count}`;
  if (selected >= 0) refreshInspectorLive();
  requestAnimationFrame(frame);
}

// ---- input ----
function bindInput() {
  const map = { ArrowLeft:'left', a:'left', A:'left', ArrowRight:'right', d:'right', D:'right',
                ArrowUp:'up', w:'up', W:'up', ArrowDown:'down', s:'down', S:'down', ' ':'action' };
  addEventListener('keydown', (e) => { if (document.activeElement.tagName === 'TEXTAREA' || document.activeElement.tagName === 'INPUT') return; const k = map[e.key]; if (k) { keys[k] = true; e.preventDefault(); } });
  addEventListener('keyup', (e) => { const k = map[e.key]; if (k) { keys[k] = false; e.preventDefault(); } });
}

// ---- ECS inspection (read live from wasm) ----
function entityJson(i) {
  const n = Number(ex.entity_json(i));
  if (n === 0) return null;
  const p = Number(ex.tex_ptr());
  return JSON.parse(new TextDecoder().decode(new Uint8Array(ex.memory.buffer, p, n)));
}

function pickEntity(clientX, clientY) {
  const rect = app.canvas.getBoundingClientRect();
  const sx = (clientX - rect.left) * (W / rect.width);
  const sy = (clientY - rect.top) * (H / rect.height);
  for (let i = entityPos.length - 1; i >= 0; i--) {
    const e = entityPos[i]; if (!e) continue;
    if (Math.abs(sx - e.x) <= e.w / 2 && Math.abs(sy - e.y) <= e.h / 2) return i;
  }
  return -1;
}

// Find the entity object in the scene document by name (for structured edits).
function sceneEntityByName(name) {
  if (!scene || !Array.isArray(scene.entities)) return null;
  return scene.entities.find(e => e.name === name) || null;
}

// Which component map actually holds a field for this entity (its own, or the prefab it inherits).
function fieldHolder(ent, comp, field) {
  const own = ent.components && ent.components[comp];
  if (own && field in own) return own;
  if (ent.from && scene.prefabs && scene.prefabs[ent.from]) {
    const pf = scene.prefabs[ent.from][comp];
    if (pf && field in pf) return pf;
  }
  if (own) return own; // create-on-write into own
  return null;
}

function setFieldByName(name, comp, field, value, type) {
  pushHistory();
  const ent = sceneEntityByName(name);
  if (!ent) { setStatus('entity not found in scene', true); return; }
  let holder = fieldHolder(ent, comp, field);
  if (!holder) {
    // create the component (and field) on the entity's own components
    ent.components = ent.components || {};
    ent.components[comp] = ent.components[comp] || {};
    holder = ent.components[comp];
  }
  holder[field] = value;
  loadScene();
  selectEntity(selected);
}

// ---- inspector panel (editable) ----
function refreshInspectorLive() {
  // update read-only runtime values (Transform x/y during play) without rebuilding inputs
  const j = entityJson(selected);
  if (!j) return;
  const set = (field, val) => {
    const el = document.querySelector(`#inspector input[data-live="${field}"]`);
    if (el && document.activeElement !== el) el.value = val;
  };
  if (j.components.Transform) { set('x', j.components.Transform.x.toFixed(1)); set('y', j.components.Transform.y.toFixed(1)); }
}

// Component factories (defaults) for "add component".
const COMP_DEFAULTS = {
  Transform: { x: 0, y: 0, vx: 0, vy: 0 },
  Sprite: { texture: 'crate', w: 32, h: 32, tint: 16777215 },
  Body: { radius: 16, tag: 'obj', dynamic: false, solid: false },
  Script: { source: 'coin' },
  PlayerController: {},
};

// All component kinds the editor can add (union of built-ins).
const ALL_COMPONENTS = ['Transform', 'Sprite', 'Body', 'Script', 'PlayerController'];

function addComponent(name, comp) {
  pushHistory();
  const ent = sceneEntityByName(name); if (!ent) return;
  ent.components = ent.components || {};
  if (!ent.components[comp]) ent.components[comp] = JSON.parse(JSON.stringify(COMP_DEFAULTS[comp] || {}));
  loadScene(); selectEntity(selected);
}

function removeComponent(name, comp) {
  pushHistory();
  const ent = sceneEntityByName(name); if (!ent) return;
  // If inherited from a prefab, override with an explicit null marker: simplest is to set own and
  // delete from own; for inherited, we shadow by setting to null and the loader skips null comps.
  ent.components = ent.components || {};
  ent.components[comp] = null;
  loadScene(); selectEntity(selected);
}

function deleteEntity(name) {
  pushHistory();
  scene.entities = (scene.entities || []).filter(e => e.name !== name);
  loadScene(); selectEntity(-1); setStatus('deleted ' + name);
}

function setParent(childName, parentName) {
  pushHistory();
  const ent = sceneEntityByName(childName);
  if (!ent) return;
  if (parentName) ent.parent = parentName; else delete ent.parent;
  loadScene(); selectEntity(selected);
  setStatus(parentName ? childName + " -> parent " + parentName : childName + " unparented");
}

// Per-component property drawer for Body: toggle circle (radius) vs box (hw/hh).
function bodyDrawer(name, fields) {
  const isBox = (fields.hw || 0) > 0 || (fields.hh || 0) > 0;
  const shapeSel = `<label class="fld"><span class="k">shape</span>
    <select data-shape="${name}">
      <option value="circle"${isBox ? '' : ' selected'}>circle</option>
      <option value="box"${isBox ? ' selected' : ''}>box</option>
    </select></label>`;
  const num = (fk) => `<label class="fld"><span class="k">${fk}</span>` +
    `<input data-comp="Body" data-field="${fk}" data-type="number" value="${fields[fk] ?? 0}"/></label>`;
  const str = (fk) => `<label class="fld"><span class="k">${fk}</span>` +
    `<input data-comp="Body" data-field="${fk}" data-type="string" value="${String(fields[fk] ?? '').replace(/"/g,'&quot;')}"/></label>`;
  const bool = (fk) => `<label class="fld"><span class="k">${fk}</span>` +
    `<select data-comp="Body" data-field="${fk}" data-type="boolean">` +
    `<option value="false"${fields[fk] ? '' : ' selected'}>false</option>` +
    `<option value="true"${fields[fk] ? ' selected' : ''}>true</option></select></label>`;
  let shapeFields = isBox ? (num('hw') + num('hh')) : num('radius');
  return shapeSel + ' ' + shapeFields + ' ' + str('tag') + ' ' + bool('dynamic') + ' ' + bool('solid');
}

function selectEntity(i) {
  selected = i;
  const panel = document.getElementById('inspector');
  if (i < 0 || i >= count) { panel.innerHTML = '<div class="muted">click an object on the canvas</div>'; return; }
  const j = entityJson(i);
  if (!j) { panel.innerHTML = '<div class="muted">no data</div>'; return; }
  const ent = sceneEntityByName(j.name);
  const present = new Set(Object.keys(j.components));
  const all = ALL_COMPONENTS;

  const compHtml = Object.entries(j.components).map(([comp, fields]) => {
    if (comp === 'Body') { return `<div class="comp"><div class="cname">Body<button class="mini del" data-del="Body" title="remove">✕</button></div><div class="cfields">${bodyDrawer(j.name, fields)}</div></div>`; }
    const rows = Object.entries(fields).map(([fk, fv]) => {
      const t = typeof fv;
      // Sprite.texture -> asset picker (dropdown of manifest ids)
      if (comp === 'Sprite' && fk === 'texture') {
        const opts = assetIds.length ? assetIds : [String(fv)];
        const cur = String(fv);
        const optHtml = opts.map(id => `<option value="${id}"${id === cur ? ' selected' : ''}>${id}</option>`).join('');
        const extra = assetIds.includes(cur) ? '' : `<option value="${cur}" selected>${cur}</option>`;
        return `<label class="fld"><span class="k">texture</span>` +
          `<select data-asset="${comp}.${fk}" data-type="string">${optHtml}${extra}</select></label>`;
      }
      if (comp === 'Script' || comp === 'PlayerController' || t === 'object') {
        return `<span class="k">${fk}</span>=<span class="v">${JSON.stringify(fv)}</span>`;
      }
      const live = (comp === 'Transform' && (fk === 'x' || fk === 'y')) ? `data-live="${fk}"` : '';
      return `<label class="fld"><span class="k">${fk}</span>` +
        `<input data-comp="${comp}" data-field="${fk}" data-type="${t}" ${live} value="${String(fv).replace(/"/g,'&quot;')}"/></label>`;
    }).join(' ');
    // Script component: an inline script editor bound to scripts[source]
    let scriptEditor = '';
    if (comp === 'Script') {
      const src = (j.components.Script && j.components.Script.source) || '';
      const code = scripts[src] || '';
      scriptEditor = `<div class="sced"><div class="sclabel">script: <b>${src}</b></div>` +
        `<textarea data-script="${src}" spellcheck="false">${code.replace(/</g,'&lt;')}</textarea></div>`;
    }
    return `<div class="comp"><div class="cname">${comp}` +
      `<button class="mini del" data-del="${comp}" title="remove">✕</button></div>` +
      `<div class="cfields">${rows || '<span class="muted">(empty)</span>'}</div>${scriptEditor}</div>`;
  }).join('');

  const missing = all.filter(c => !present.has(c));
  const addHtml = missing.length
    ? `<div class="addrow">add: ${missing.map(c => `<button class="mini add" data-add="${c}">+${c}</button>`).join(' ')}</div>`
    : '';

  const others = (scene.entities || []).map(e => e.name).filter(n => n && n !== j.name);
  const curParent = (ent && ent.parent) || "";
  const parentRow = `<div class="parentrow">parent:
    <select data-parent="${j.name}">
      <option value=""${curParent === "" ? " selected" : ""}>(none)</option>
      ${others.map(n => `<option value="${n}"${n === curParent ? " selected" : ""}>${n}</option>`).join("")}
    </select></div>`;
  panel.innerHTML = `<div class="entname">#${j.id} ${j.name}<button class="mini entdel" data-entdel="${j.name}" title="delete entity">🗑</button></div>${parentRow}${compHtml}${addHtml}`;

  panel.querySelectorAll('select[data-shape]').forEach(sel => {
    sel.addEventListener('change', () => {
      // toggle shape: circle -> radius field only (clear hw/hh); box -> hw/hh (clear radius)
      pushHistory();
      const e = sceneEntityByName(sel.dataset.shape);
      if (!e) return;
      e.components = e.components || {};
      const b = e.components.Body = e.components.Body || {};
      if (sel.value === 'box') { b.hw = b.hw || 24; b.hh = b.hh || 24; delete b.radius; }
      else { b.radius = b.radius || 16; delete b.hw; delete b.hh; }
      loadScene(); selectEntity(selected);
    });
  });
  panel.querySelectorAll('select[data-asset]').forEach(sel => {
    sel.addEventListener('change', () => {
      const [comp, field] = sel.dataset.asset.split('.');
      setFieldByName(j.name, comp, field, sel.value, 'string');
    });
  });
  panel.querySelectorAll('input[data-field]').forEach(inp => {
    inp.addEventListener('change', () => {
      const comp = inp.dataset.comp, field = inp.dataset.field, type = inp.dataset.type;
      let v = inp.value;
      if (type === 'number') v = parseFloat(v); else if (type === 'boolean') v = (v === 'true' || v === '1');
      setFieldByName(j.name, comp, field, v, type);
    });
  });
  panel.querySelectorAll('select[data-comp="Body"]').forEach(sel => {
    sel.addEventListener('change', () => {
      const t = sel.dataset.type; let v = sel.value;
      if (t === 'number') v = parseFloat(v); else if (t === 'boolean') v = (v === 'true');
      setFieldByName(j.name, 'Body', sel.dataset.field, v, t);
    });
  });
  panel.querySelectorAll('button[data-del]').forEach(b => b.addEventListener('click', () => removeComponent(j.name, b.dataset.del)));
  panel.querySelectorAll('button[data-add]').forEach(b => b.addEventListener('click', () => addComponent(j.name, b.dataset.add)));
  const psel = panel.querySelector('select[data-parent]');
  if (psel) psel.addEventListener('change', () => setParent(psel.dataset.parent, psel.value));
  const entDel = panel.querySelector('button[data-entdel]');
  if (entDel) entDel.addEventListener('click', () => deleteEntity(entDel.dataset.entdel));
  panel.querySelectorAll('textarea[data-script]').forEach(ta => {
    ta.addEventListener('input', () => { scripts[ta.dataset.script] = ta.value; });
    ta.addEventListener('change', () => { loadScene(); selectEntity(selected); });
  });
  window.__selected = j;
}

function bindPick() {
  app.canvas.addEventListener('click', (ev) => selectEntity(pickEntity(ev.clientX, ev.clientY)));
}

// ---- create entity (structured) ----
function newEntity(kind) {
  pushHistory();
  const presets = {
    player: { Transform:{x:120,y:120}, Sprite:{texture:'hero',w:40,h:40}, Body:{radius:20,tag:'player',dynamic:true}, PlayerController:{} },
    coin:   { Transform:{x:260,y:120}, Sprite:{texture:'coin',w:28,h:28}, Body:{radius:14,tag:'coin',dynamic:false}, Script:{source:'coin'} },
    crate:  { Transform:{x:380,y:160}, Sprite:{texture:'crate',w:64,h:64}, Body:{radius:40,tag:'wall',dynamic:false,solid:true} },
  };
  const base = kind + Date.now().toString().slice(-4);
  scene.entities.push({ name: base, components: JSON.parse(JSON.stringify(presets[kind] || presets.coin)) });
  loadScene();
  setStatus('added ' + kind);
}

// ---- JSON text editor (advanced) ----
function exportGame() {
  const pkg = JSON.stringify({ scripts, scene, assets }, null, 2);
  const blob = new Blob([pkg], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'game.json';
  a.click();
  URL.revokeObjectURL(a.href);
  setStatus('exported game.json (drop into dist/ to publish)');
  window.__exported = pkg;
}

function syncTextarea() { document.getElementById('src').value = JSON.stringify({ scripts, scene, assets }, null, 2); }
function applyTextarea() {
  pushHistory();
  try {
    const pkg = JSON.parse(document.getElementById('src').value);
    if (pkg.scene) scene = pkg.scene;
    if (pkg.scripts) scripts = pkg.scripts;
    loadScene(); selectEntity(-1);
  } catch (e) { setStatus('JSON parse error: ' + e.message, true); }
}

async function run() {
  await bootPixi();
  await loadAtlas();
  try { const m = await (await fetch('./assets/manifest.json')).json(); assets = m.assets || {}; assetIds = Object.keys(assets); }
  catch (e) { assets = {}; assetIds = []; }
  await instantiate();
  // load the shipped JSON scene + the coin script from disk (each user's local copy)
  scene = await (await fetch('./level1.scene.json')).json();
  try { scripts = { coin: await (await fetch('./coin.lua')).text() }; } catch { scripts = {}; }
  bindInput(); bindPick();
  document.getElementById('reload').addEventListener('click', () => loadScene());
  document.getElementById('applyjson').addEventListener('click', applyTextarea);
  document.getElementById('export').addEventListener('click', exportGame);
  document.getElementById('undo').addEventListener('click', undo);
  document.getElementById('redo').addEventListener('click', redo);
  addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  });
  document.querySelectorAll('[data-new]').forEach(b => b.addEventListener('click', () => newEntity(b.dataset.new)));
  loadScene(); syncTextarea(); selectEntity(-1);
  requestAnimationFrame(frame);
  window.__ex = ex;
  window.__scene = () => scene;
  window.__editor = { ready: true, atlasFrames: Object.keys(framesMap), get scene() { return scene; } };
}

run();
