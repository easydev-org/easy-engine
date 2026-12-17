// W6 — server侧收口: host a downloadable .wasm logic pack behind the SAME GameModule interface the server
// already uses, so `createGamesServer` / LAN host can serve wasm games with zero special-casing. Plus an
// anti-cheat guard: the server is authoritative (intent-only, per-seat views), and every accepted intent
// is appended to a replay log so a client's claimed outcome can be re-derived server-side.
//
// CRITICAL: one wasm INSTANCE = one match. A wasm pack owns its game state in its own linear memory, so two
// rooms sharing an instance would share (and corrupt) each other's game. Therefore we compile the module
// ONCE, then instantiate a FRESH instance per create() (rooms get independent state).
import type { GameState, PlayerId } from '../core.js';
import type { GameModule, GameView } from './module.js';
import type { WasmExports } from './host.js';

export interface WasmMeta { id: string; title: string; minSeats: number; maxSeats: number }

const imports = { env: { abort: () => { throw new Error('wasm abort'); } } };

function encInto(ex: WasmExports, mem: WebAssembly.Memory, s: string): number {
  const bytes = new TextEncoder().encode(s);
  const p = ex.alloc(4 + bytes.length);
  new DataView(mem.buffer).setUint32(p, bytes.length, true);
  new Uint8Array(mem.buffer, p + 4, bytes.length).set(bytes);
  return p;
}
function decFrom(mem: WebAssembly.Memory, ptr: number): string {
  const len = new DataView(mem.buffer).getUint32(ptr, true);
  return new TextDecoder().decode(new Uint8Array(mem.buffer, ptr + 4, len));
}


/** Strip parity-only diagnostic fields (e.g. `x` with hidden roles/decks) before a view reaches a client. */
function sanitizeView(raw: Record<string, unknown>): GameView {
  const v = { ...raw } as Record<string, unknown>;
  delete v.x;
  delete v._diag;
  return v as unknown as GameView;
}

interface WasmHandle { wasm: { ex: WasmExports; mem: WebAssembly.Memory; gid: number }; replay: { seat: number; msg: Record<string, unknown> }[] }

/** Build a GameModule that instantiates a FRESH wasm instance per match from a precompiled Module. */
export function wasmGameModule(compiled: WebAssembly.Module, meta: WasmMeta): GameModule {
  return {
    id: meta.id, title: meta.title, minSeats: meta.minSeats, maxSeats: meta.maxSeats,
    create(seed: number, seats: number): GameState {
      const instance = new WebAssembly.Instance(compiled, imports);
      const ex = instance.exports as unknown as WasmExports;
      const mem = ex.memory;
      const gid = ex.create(seed >>> 0, seats);
      const g: WasmHandle = { wasm: { ex, mem, gid }, replay: [] };
      return g as unknown as GameState;
    },
    view(g: GameState, viewer: PlayerId | null): GameView {
      const h = (g as unknown as WasmHandle).wasm;
      const seat = viewer === null ? -1 : viewer;
      return sanitizeView(JSON.parse(decFrom(h.mem, h.ex.gview(h.gid, seat))) as Record<string, unknown>);
    },
    intent(g: GameState, msg: Record<string, unknown>, seat: PlayerId): string | undefined {
      const h = (g as unknown as WasmHandle).wasm;
      const rc = h.ex.intent(h.gid, seat, encInto(h.ex, h.mem, JSON.stringify(msg)));
      if (rc !== 0) return `rejected(${rc})`;
      (g as unknown as WasmHandle).replay.push({ seat, msg }); // authoritative log (re-derivable)
      return undefined;
    },
  };
}

/** Async helper: compile pack bytes, then wrap. (Compile once — every room instantiates cheaply.) */
export async function loadWasmModule(bytes: BufferSource, meta: WasmMeta): Promise<GameModule> {
  const compiled = await WebAssembly.compile(bytes);
  return wasmGameModule(compiled, meta);
}

/** Wrap an already-instantiated single instance (one match per module — for tests / single-room clients). */
export function singleInstanceModule(instance: WebAssembly.Instance, meta: WasmMeta): GameModule {
  let handle: WasmHandle | undefined;
  return {
    id: meta.id, title: meta.title, minSeats: meta.minSeats, maxSeats: meta.maxSeats,
    create(seed: number, seats: number): GameState {
      const ex = instance.exports as unknown as WasmExports;
      const mem = ex.memory;
      const gid = ex.create(seed >>> 0, seats);
      handle = { wasm: { ex, mem, gid }, replay: [] };
      return handle as unknown as GameState;
    },
    view(g: GameState, viewer: PlayerId | null): GameView {
      const h = (g as unknown as WasmHandle).wasm;
      return sanitizeView(JSON.parse(decFrom(h.mem, h.ex.gview(h.gid, viewer === null ? -1 : viewer))) as Record<string, unknown>);
    },
    intent(g: GameState, msg: Record<string, unknown>, seat: PlayerId): string | undefined {
      const h = (g as unknown as WasmHandle).wasm;
      const rc = h.ex.intent(h.gid, seat, encInto(h.ex, h.mem, JSON.stringify(msg)));
      if (rc !== 0) return `rejected(${rc})`;
      (g as unknown as WasmHandle).replay.push({ seat, msg });
      return undefined;
    },
  };
}

/** Anti-cheat: replay the server's authoritative intent log on a FRESH wasm instance and return the view. */
export async function verifyReplay(wasmBytes: BufferSource, seed: number, seats: number, log: { seat: number; msg: Record<string, unknown> }[]): Promise<GameView> {
  const { instance } = await WebAssembly.instantiate(wasmBytes, imports);
  const ex = instance.exports as unknown as WasmExports;
  const mem = ex.memory;
  const gid = ex.create(seed >>> 0, seats);
  for (const { seat, msg } of log) ex.intent(gid, seat, encInto(ex, mem, JSON.stringify(msg)));
  return sanitizeView(JSON.parse(decFrom(mem, ex.gview(gid, 0))) as Record<string, unknown>);
}
