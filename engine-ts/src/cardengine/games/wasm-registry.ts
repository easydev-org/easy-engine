// Wasm pack registry — load downloadable game .wasm files and register them as GameModules so the EXISTING
// authoritative server / LAN host / client host them with zero special-casing. A "pack" is:
//   <id>.wasm  +  optional <id>.meta.json  ({ id, title, minSeats, maxSeats })
// Missing meta defaults to blackjack-like (1..4). This is the "download a game pack → play" entry point.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { registerGame, getGame } from './module.js';
import { wasmGameModule } from './wasm-module.js';

export interface PackMeta { id: string; title: string; minSeats: number; maxSeats: number }

const wasmImports = { env: { abort: () => { throw new Error('wasm abort'); } } };

/** Instantiate one .wasm pack as a GameModule (no registration). */
export async function loadWasmPack(wasmPath: string, meta: Partial<PackMeta> = {}): Promise<ReturnType<typeof wasmGameModule>> {
  const bytes = readFileSync(wasmPath);
  const { instance } = await WebAssembly.instantiate(bytes, wasmImports);
  const id = meta.id ?? path.basename(wasmPath, '.wasm');
  const m: PackMeta = { id, title: meta.title ?? id, minSeats: meta.minSeats ?? 1, maxSeats: meta.maxSeats ?? 4 };
  return wasmGameModule(instance, m);
}

/** Load and register every <id>.wasm in `dir` (reads <id>.meta.json when present). Returns registered ids. */
export async function registerWasmPacks(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const ids: string[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.wasm')) continue;
    const base = f.slice(0, -5);
    let meta: Partial<PackMeta> = {};
    const mp = path.join(dir, base + '.meta.json');
    if (existsSync(mp)) { try { meta = JSON.parse(readFileSync(mp, 'utf8')); } catch { /* ignore */ } }
    try {
      const mod = await loadWasmPack(path.join(dir, f), { ...meta, id: meta.id ?? base });
      registerGame(mod);
      ids.push(mod.id);
    } catch (e) { /* skip unloadable packs */ void e; }
  }
  return ids;
}

/** Register a single pack from raw bytes (browser: fetched ArrayBuffer; Node: buffer). */
export async function registerWasmBytes(bytes: BufferSource, meta: PackMeta): Promise<string> {
  const { instance } = await WebAssembly.instantiate(bytes, wasmImports);
  const mod = wasmGameModule(instance, meta);
  registerGame(mod);
  return mod.id;
}

export { getGame };
