// CLIENT ASSET MANAGER — downloads, caches (Cache Storage) and INCREMENTALLY updates the two kinds of
// game assets, tracked SEPARATELY:
//
//   1. LOGIC  (wasm)     — packs/<game>.wasm + packs/<game>.meta.json  (the authoritative game rules)
//   2. CLIENT ART        — cards/*.png (+ theme packs, later sounds/fonts/atlases)  (visual only)
//
// A manifest (manifest.json) lists the LATEST version of the app, of each game's logic pack, and of the
// client art bundle, with per-file {path, sha256, bytes}. The manager:
//   · compares the INSTALLED version (localStorage: installed version + file hash map) with the manifest;
//   · downloads only files whose hash changed (INCREMENTAL update — not the whole bundle);
//   · deletes files that are no longer listed for the new version;
//   · caches every fetched file in Cache Storage ('easy-engine-assets-v1') so the next visit is instant and
//     works offline;
//   · exposes per-game status for the home UI: installed vs latest version, size, update available.
//
// Storage choice: Cache Storage (async, quota-friendly, can hold MBs of PNG/wasm) for binary assets;
// localStorage only for small metadata (installed versions + hash index + seat tokens).
import { sha256Hex } from './hash.js';

export interface ManifestFile { path: string; sha256: string; bytes: number }
export interface GameManifest {
  id: string; title: string; minSeats: number; maxSeats: number;
  version: string;
  logic: { version: string; files: ManifestFile[] };
  art: { version: string; files: ManifestFile[] };
}
export interface AssetManifest { app: { version: string }; games: GameManifest[]; art?: { version: string; files: ManifestFile[] } }

export interface InstalledGame { version: string; logicVersion: string; artVersion: string; files: Record<string, string>; bytes: number }
export interface InstalledState { games: Record<string, InstalledGame>; artVersion?: string; artFiles?: Record<string, string> }

const CACHE = 'easy-engine-assets-v1';
const META_KEY = 'easy-engine:assets';
const baseUrl = () => new URL('./', typeof location !== 'undefined' ? location.href : 'http://localhost/');

function loadState(): InstalledState {
  try { const s = (typeof localStorage !== 'undefined' ? localStorage.getItem(META_KEY) : null); return s ? JSON.parse(s) as InstalledState : { games: {} }; }
  catch { return { games: {} }; }
}
function saveState(st: InstalledState): void { try { if (typeof localStorage !== 'undefined') localStorage.setItem(META_KEY, JSON.stringify(st)); } catch { /* quota/private mode */ } }
function metaKeyFor(id: string): string { return 'easy-engine:assets:game:' + id; }

async function cache(): Promise<Cache | undefined> { try { return typeof caches !== 'undefined' ? await caches.open(CACHE) : undefined; } catch { return undefined; } }

/** Bytes of a cached (or fetched) file. */
export async function readAsset(file: ManifestFile, onProgress?: (n: number) => void): Promise<Uint8Array> {
  const url = new URL(file.path, baseUrl()).href;
  const c = await cache();
  if (c) {
    const hit = await c.match(url);
    if (hit) { const b = new Uint8Array(await hit.arrayBuffer()); if ((await sha256Hex(b)) === file.sha256) { onProgress?.(b.length); return b; } }
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch ${file.path}: ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  onProgress?.(buf.length);
  if ((await sha256Hex(buf)) !== file.sha256) throw new Error(`hash mismatch for ${file.path}`);
  if (c) { try { await c.put(url, new Response(buf.slice().buffer, { headers: { 'content-type': contentType(file.path) } })); } catch { /* quota */ } }
  return buf;
}

function contentType(p: string): string {
  if (p.endsWith('.wasm')) return 'application/wasm';
  if (p.endsWith('.png')) return 'image/png';
  if (p.endsWith('.json')) return 'application/json';
  if (p.endsWith('.js')) return 'text/javascript';
  return 'application/octet-stream';
}

/** Does the cache already contain a valid copy of every file in `files`? */
export async function isCached(files: ManifestFile[]): Promise<boolean> {
  const c = await cache(); if (!c) return false;
  for (const f of files) { const hit = await c.match(new URL(f.path, baseUrl()).href); if (!hit) return false; }
  return true;
}

export type UpdateProgress = (done: { file: string; bytes: number; total: number; filesDone: number; filesTotal: number }) => void;

/** Incrementally install/update one game (logic + art): fetch only changed files, drop obsolete ones. */
export async function installGame(g: GameManifest, onProgress?: UpdateProgress): Promise<InstalledGame> {
  const st = loadState();
  const prev = st.games[g.id] ?? JSON.parse(localStorage.getItem(metaKeyFor(g.id)) || 'null') as InstalledGame | null;
  const prevFiles = prev?.files ?? {};
  const files = [...g.logic.files, ...g.art.files];
  const total = files.reduce((a, f) => a + f.bytes, 0);
  const c = await cache();
  let doneBytes = 0, filesDone = 0;
  const newFiles: Record<string, string> = {};
  for (const f of files) {
    const changed = prevFiles[f.path] !== f.sha256;
    const url = new URL(f.path, baseUrl()).href;
    if (changed) {
      // re-download (readAsset verifies hash + caches)
      await readAsset(f, (n) => { doneBytes += Math.min(n, f.bytes); onProgress?.({ file: f.path, bytes: doneBytes, total, filesDone, filesTotal: files.length }); });
    } else {
      // unchanged: keep cached copy (and make sure it exists)
      if (c && !(await c.match(url))) await readAsset(f);
    }
    newFiles[f.path] = f.sha256;
    filesDone++; doneBytes += changed ? 0 : f.bytes;
    onProgress?.({ file: f.path, bytes: doneBytes, total, filesDone, filesTotal: files.length });
  }
  // delete files that are no longer part of the new version (incremental cleanup)
  if (c) for (const oldPath of Object.keys(prevFiles)) {
    if (!(oldPath in newFiles)) { try { await c.delete(new URL(oldPath, baseUrl()).href); } catch { /* */ } }
  }
  const rec: InstalledGame = { version: g.version, logicVersion: g.logic.version, artVersion: g.art.version, files: newFiles, bytes: g.art.files.reduce((a, f) => a + f.bytes, 0) + g.logic.files.reduce((a, f) => a + f.bytes, 0) };
  st.games[g.id] = rec; saveState(st);
  try { localStorage.setItem(metaKeyFor(g.id), JSON.stringify(rec)); } catch { /* */ }
  return rec;
}

/** Install/update ONLY the shared client art (cards/*.png, themes). Independent of game logic. */
export async function installArt(art: { version: string; files: ManifestFile[] }, onProgress?: UpdateProgress): Promise<boolean> {
  const st = loadState();
  const prev = st.artFiles ?? {};
  const total = art.files.reduce((a, f) => a + f.bytes, 0);
  let done = 0;
  const newFiles: Record<string, string> = {};
  for (let i = 0; i < art.files.length; i++) {
    const f = art.files[i]!;
    if (prev[f.path] !== f.sha256) await readAsset(f, (n) => { done += Math.min(n, f.bytes); onProgress?.({ file: f.path, bytes: done, total, filesDone: i, filesTotal: art.files.length }); });
    else done += f.bytes;
    newFiles[f.path] = f.sha256;
    onProgress?.({ file: f.path, bytes: done, total, filesDone: i + 1, filesTotal: art.files.length });
  }
  const c = await cache();
  if (c) for (const oldPath of Object.keys(prev)) if (!(oldPath in newFiles)) { try { await c.delete(new URL(oldPath, baseUrl()).href); } catch { /* */ } }
  st.artVersion = art.version; st.artFiles = newFiles; saveState(st);
  return true;
}

/** Remove a game from the cache. */
export async function uninstallGame(id: string): Promise<void> {
  const st = loadState(); const rec = st.games[id]; if (!rec) return;
  const c = await cache();
  if (c) for (const p of Object.keys(rec.files)) { try { await c.delete(new URL(p, baseUrl()).href); } catch { /* */ } }
  delete st.games[id]; saveState(st); try { localStorage.removeItem(metaKeyFor(id)); } catch { /* */ }
}

/** Per-game status for the home UI: installed (logic/art versions) vs latest (manifest). */
export interface GameStatus { game: GameManifest; installed?: InstalledGame; logicUpdate: boolean; artUpdate: boolean; anyUpdate: boolean; cachedBytes: number }
export function statusFor(manifest: AssetManifest): GameStatus[] {
  const st = loadState();
  return manifest.games.map((g) => {
    const inst = st.games[g.id];
    const logicUpdate = !inst || inst.logicVersion !== g.logic.version;
    const artUpdate = !inst || inst.artVersion !== g.art.version;
    return { game: g, ...(inst ? { installed: inst } : {}), logicUpdate, artUpdate, anyUpdate: logicUpdate || artUpdate, cachedBytes: inst?.bytes ?? 0 };
  });
}

export async function fetchManifest(): Promise<AssetManifest> {
  const res = await fetch(new URL('./manifest.json', baseUrl()).href);
  if (!res.ok) throw new Error('manifest fetch failed: ' + res.status);
  return await res.json() as AssetManifest;
}

export { loadState, saveState };
