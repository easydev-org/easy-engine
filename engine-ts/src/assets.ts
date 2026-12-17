// CLIENT ASSET MANAGER — two asset kinds, versioned independently but downloaded through ONE entry:
//
//   · CLIENT ART  (all games share it)  cards/*.png + themes/*.json — needed to RENDER any game.
//     Downloaded once on the first game click (incremental afterwards).
//   · LOGIC PACK  (one per game)        packs/<id>.wasm + .meta.json — the game rules (only 10–36 KB each).
//     Downloaded together with the client art when a game is clicked; kept cached for local/offline play,
//     replays, or hosting a local authoritative server.
//
// A manifest (manifest.json) lists the latest app/art version and, per game, the logic-pack version, with
// {path, sha256, bytes} per file. The manager compares the installed hash index to the manifest and only
// downloads CHANGED files (incremental), verifies sha256, stores binaries in Cache Storage
// ('easy-engine-assets-v1') and small metadata (versions + hash index) in localStorage.
import { sha256Hex } from './hash.js';

export interface ManifestFile { path: string; sha256: string; bytes: number }
export interface GameManifest {
  id: string; title: string; minSeats: number; maxSeats: number;
  version: string;
  logic: { version: string; files: ManifestFile[] };
  art: { version: string; files: ManifestFile[] };
}
export interface AssetManifest { app: { version: string }; games: GameManifest[]; art?: { version: string; files: ManifestFile[] } }

export interface InstalledLogic { version: string; files: Record<string, string>; bytes: number }
export interface InstalledState { logic: Record<string, InstalledLogic>; artVersion?: string; artFiles?: Record<string, string> }

const CACHE = 'easy-engine-assets-v1';
const META_KEY = 'easy-engine:assets-v2';
const baseUrl = () => new URL('./', typeof location !== 'undefined' ? location.href : 'http://localhost/');

function loadState(): InstalledState {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(META_KEY) : null;
    if (raw) { const s = JSON.parse(raw) as InstalledState; return { logic: s.logic ?? {}, ...(s.artVersion ? { artVersion: s.artVersion } : {}), ...(s.artFiles ? { artFiles: s.artFiles } : {}) }; }
  } catch { /* */ }
  return { logic: {} };
}
function saveState(st: InstalledState): void { try { if (typeof localStorage !== 'undefined') localStorage.setItem(META_KEY, JSON.stringify(st)); } catch { /* quota/private */ } }
async function cache(): Promise<Cache | undefined> { try { return typeof caches !== 'undefined' ? await caches.open(CACHE) : undefined; } catch { return undefined; } }

function contentType(p: string): string {
  if (p.endsWith('.wasm')) return 'application/wasm';
  if (p.endsWith('.png')) return 'image/png';
  if (p.endsWith('.json')) return 'application/json';
  if (p.endsWith('.js')) return 'text/javascript';
  return 'application/octet-stream';
}

/** Content-addressed cache URL for a manifest file: same path + ?v=<sha256>. A changed file gets a NEW
 *  URL, so a service worker that cache-firsts /themes/ or /cards/ can never hand back a stale copy. */
export function assetUrl(file: { path: string; sha256: string }): string {
  const u = new URL(file.path, baseUrl()); u.searchParams.set('v', file.sha256.slice(0, 16)); return u.href;
}

/** Fetch one file into the cache (verifying sha256); returns its bytes. Uses the cache when valid. */
export async function readAsset(file: ManifestFile, onProgress?: (n: number) => void, force = false): Promise<Uint8Array> {
  const url = assetUrl(file);
  const c = await cache();
  if (c && !force) {
    const hit = await c.match(url);
    if (hit) { const b = new Uint8Array(await hit.arrayBuffer()); if ((await sha256Hex(b)) === file.sha256) { onProgress?.(b.length); return b; } }
  }
  const res = await fetch(url, force ? { cache: 'reload' } : undefined);
  if (!res.ok) throw new Error(`fetch ${file.path}: ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if ((await sha256Hex(buf)) !== file.sha256) throw new Error(`hash mismatch for ${file.path}`);
  onProgress?.(buf.length);
  if (c) { try { await c.put(url, new Response(buf.slice().buffer, { headers: { 'content-type': contentType(file.path) } })); } catch { /* quota */ } }
  return buf;
}

export type UpdateProgress = (done: { file: string; bytes: number; total: number; filesDone: number; filesTotal: number }) => void;

/** Install/update the shared CLIENT ART only (cards + themes). Incremental: only changed files are fetched. */
export async function installArt(art: { version: string; files: ManifestFile[] }, onProgress?: UpdateProgress): Promise<boolean> {
  const st = loadState();
  const prev = st.artFiles ?? {};
  const total = art.files.reduce((a, f) => a + f.bytes, 0);
  let done = 0;
  const newFiles: Record<string, string> = {};
  for (let i = 0; i < art.files.length; i++) {
    const f = art.files[i]!;
    if (prev[f.path] !== f.sha256) await readAsset(f, () => { done += f.bytes; onProgress?.({ file: f.path, bytes: done, total, filesDone: i + 1, filesTotal: art.files.length }); }, true);
    else { done += f.bytes; await readAsset(f).catch(() => { /* ensure cached */ }); }
    newFiles[f.path] = f.sha256;
    onProgress?.({ file: f.path, bytes: done, total, filesDone: i + 1, filesTotal: art.files.length });
  }
  const c = await cache();
  if (c) for (const oldPath of Object.keys(prev)) if (!(oldPath in newFiles)) { try { await c.delete(assetUrl({ path: oldPath, sha256: prev[oldPath]! })); } catch { /* */ } }
  st.artVersion = art.version; st.artFiles = newFiles; saveState(st);
  return true;
}

/** Install/update ONE game's LOGIC PACK (wasm + meta) — separate from art. Incremental per file. */
export async function installLogic(g: GameManifest, onProgress?: UpdateProgress): Promise<InstalledLogic> {
  const st = loadState();
  const prev = st.logic[g.id];
  const prevFiles = prev?.files ?? {};
  const files = g.logic.files;
  const total = files.reduce((a, f) => a + f.bytes, 0);
  let done = 0;
  const newFiles: Record<string, string> = {};
  for (let i = 0; i < files.length; i++) {
    const f = files[i]!;
    const changed = prevFiles[f.path] !== f.sha256;
    if (changed) await readAsset(f, () => { done += f.bytes; onProgress?.({ file: f.path, bytes: done, total, filesDone: i + 1, filesTotal: files.length }); }, true);
    else { done += f.bytes; await readAsset(f).catch(() => { /* ensure cached */ }); }
    newFiles[f.path] = f.sha256;
    onProgress?.({ file: f.path, bytes: done, total, filesDone: i + 1, filesTotal: files.length });
  }
  const c = await cache();
  if (c) for (const oldPath of Object.keys(prevFiles)) if (!(oldPath in newFiles)) { try { await c.delete(assetUrl({ path: oldPath, sha256: prevFiles[oldPath]! })); } catch { /* */ } }
  const rec: InstalledLogic = { version: g.logic.version, files: newFiles, bytes: files.reduce((a, f) => a + f.bytes, 0) };
  st.logic[g.id] = rec; saveState(st);
  return rec;
}

/** Remove a game's logic pack (the shared art stays). */
export async function uninstallLogic(id: string): Promise<void> {
  const st = loadState(); const rec = st.logic[id]; if (!rec) return;
  const c = await cache();
  if (c) for (const p of Object.keys(rec.files)) { try { await c.delete(assetUrl({ path: p, sha256: rec.files[p]! })); } catch { /* */ } }
  if (c) for (const p of Object.keys(rec.files)) { try { await c.delete(new URL(p, baseUrl()).href); } catch { /* */ } }
  delete st.logic[id]; saveState(st);
}

/** Remove the shared art cache (games will need to re-download art to render). */
export async function uninstallArt(): Promise<void> {
  const st = loadState();
  const c = await cache();
  for (const p of Object.keys(st.artFiles ?? {})) { try { await c!.delete(assetUrl({ path: p, sha256: st.artFiles![p]! })); } catch { /* */ } }
  if (c) for (const p of Object.keys(st.artFiles ?? {})) { try { await c.delete(new URL(p, baseUrl()).href); } catch { /* */ } }
  delete st.artVersion; delete st.artFiles; saveState(st);
}

/** Per-game status for the home UI. */
export interface GameStatus {
  game: GameManifest;
  /** installed art version (shared) vs the game's expected art version */
  artInstalled: boolean; artUpdate: boolean;
  /** installed logic pack for this game */
  logic?: InstalledLogic; logicUpdate: boolean;
  /** can start ONLINE play now (art only), and LOCAL play now (art + logic) */
  canPlayOnline: boolean; canPlayLocal: boolean;
  logicBytes: number;
}
export function statusFor(manifest: AssetManifest): GameStatus[] {
  const st = loadState();
  const artReady = !!st.artVersion;
  const artMatches = artReady && !!manifest.art && st.artVersion === manifest.art.version;
  return manifest.games.map((g) => {
    const logic = st.logic[g.id];
    const logicUpdate = !logic || logic.version !== g.logic.version;
    // the game's art track shares the global art bundle version
    const artSameForGame = artReady && st.artVersion === g.art.version;
    return {
      game: g, artInstalled: artSameForGame, artUpdate: !artSameForGame,
      ...(logic ? { logic } : {}), logicUpdate,
      canPlayOnline: artSameForGame, canPlayLocal: artSameForGame && !!logic && !logicUpdate,
      logicBytes: g.logic.files.reduce((a, f) => a + f.bytes, 0),
    };
  });
}

export async function fetchManifest(): Promise<AssetManifest> {
  const res = await fetch(new URL('./manifest.json', baseUrl()).href);
  if (!res.ok) throw new Error('manifest fetch failed: ' + res.status);
  return await res.json() as AssetManifest;
}

export { loadState, saveState };
