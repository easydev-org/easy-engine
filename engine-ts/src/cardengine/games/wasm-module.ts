// W6 — server侧收口: host a downloadable .wasm logic pack behind the SAME GameModule interface the server
// already uses, so `createGamesServer` / LAN host can serve wasm games with zero special-casing. Plus an
// anti-cheat guard: the server is authoritative (intent-only, per-seat views), and every accepted intent
// is appended to a replay log so a client's claimed outcome can be re-derived server-side.
import type { GameState, PlayerId } from '../core.js';
import type { GameModule, GameView } from './module.js';
import type { WasmExports } from './host.js';

/** Wrap a loaded game .wasm as a GameModule so the existing authoritative server hosts it unchanged.
 *  State (GameState) is opaque here — the wasm owns it; the adapter marshals intents/views over the ABI. */
export function wasmGameModule(instance: WebAssembly.Instance, meta: { id: string; title: string; minSeats: number; maxSeats: number }): GameModule {
  const ex = instance.exports as unknown as WasmExports;
  const mem = ex.memory;
  const enc = (s: string): number => {
    const bytes = new TextEncoder().encode(s);
    const p = ex.alloc(4 + bytes.length);
    new DataView(mem.buffer).setUint32(p, bytes.length, true);
    new Uint8Array(mem.buffer, p + 4, bytes.length).set(bytes);
    return p;
  };
  const dec = (ptr: number): string => {
    const len = new DataView(mem.buffer).getUint32(ptr, true);
    return new TextDecoder().decode(new Uint8Array(mem.buffer, ptr + 4, len));
  };
  // one wasm instance = one match (the server keeps one GameState per room; here the wasm holds it).
  let gid = -1;
  // A tiny shim GameState that carries the wasm gid + replay log so the server's generic code paths work.
  return {
    id: meta.id,
    title: meta.title,
    minSeats: meta.minSeats,
    maxSeats: meta.maxSeats,
    create(_seed: number, seats: number): GameState {
      gid = ex.create(_seed >>> 0, seats);
      const g = { wasm: { ex, gid, seats }, replay: [] as { seat: number; msg: Record<string, unknown> }[] } as unknown as GameState;
      return g;
    },
    view(g: GameState, viewer: PlayerId | null): GameView {
      const h = (g as unknown as { wasm: { ex: WasmExports; gid: number } }).wasm;
      const seat = viewer === null ? 0 : viewer;
      return JSON.parse(dec(h.ex.gview(h.gid, seat))) as GameView;
    },
    intent(g: GameState, msg: Record<string, unknown>, seat: PlayerId): string | undefined {
      const h = (g as unknown as { wasm: { ex: WasmExports; gid: number } }).wasm;
      const replay = (g as unknown as { replay: { seat: number; msg: Record<string, unknown> }[] }).replay;
      const rc = h.ex.intent(h.gid, seat, enc(JSON.stringify(msg)));
      if (rc !== 0) return `rejected(${rc})`;
      replay.push({ seat, msg }); // server-side authoritative log (anti-cheat: re-derivable)
      return undefined;
    },
  };
}

/** Anti-cheat: replay the server's authoritative intent log on a FRESH wasm instance and compare the final
 *  view to the live one. A mismatch means state was tampered with out-of-band. */
export async function verifyReplay(wasmBytes: BufferSource, seed: number, seats: number, log: { seat: number; msg: Record<string, unknown> }[]): Promise<GameView> {
  const { instance } = await WebAssembly.instantiate(wasmBytes, { env: { abort: () => { throw new Error('abort'); } } });
  const ex = instance.exports as unknown as WasmExports;
  const mem = ex.memory;
  const enc = (s: string): number => { const b = new TextEncoder().encode(s); const p = ex.alloc(4 + b.length); new DataView(mem.buffer).setUint32(p, b.length, true); new Uint8Array(mem.buffer, p + 4, b.length).set(b); return p; };
  const gid = ex.create(seed >>> 0, seats);
  for (const { seat, msg } of log) ex.intent(gid, seat, enc(JSON.stringify(msg)));
  const rp = ex.gview(gid, 0);
  const len = new DataView(mem.buffer).getUint32(rp, true);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(mem.buffer, rp + 4, len)));
}
