// EngineHost — the transport seam that makes LOCAL-FIRST and OFFICIAL-SERVER the same client.
//
// The UI only ever calls host.send(intent) and listens for host state. WHICH authority executes that
// intent is swappable:
//   · LocalHost  — runs the GameModule in-process (single-device, LAN host, or "local authority").
//   · RemoteHost — sends the intent to an authoritative games-server over a WebSocket (official server
//                  OR the LAN host's machine), receiving per-seat views.
//
// Both drive the SAME GameModule code, so behaviour is identical (the engine is deterministic: seed +
// intent sequence). A client can start on LocalHost and "hand off" to RemoteHost (or vice-versa) by
// switching implementations — the UI doesn't change.
import type { GameState, PlayerId } from '../core.js';
import { getGame, type GameModule, type GameView } from './module.js';
import { serialize, deserialize } from '../persist.js';

export interface HostHandlers {
  onView: (view: GameView) => void;
  onSeat?: (seat: PlayerId) => void;
  onError?: (reason: string) => void;
  onClose?: () => void;
}

export interface EngineHost {
  send(msg: Record<string, unknown>): void;
  readonly seat: PlayerId;
  /** switch the local viewpoint/active seat (local multi-player rooms); no-op for remote hosts */
  setSeat?(seat: PlayerId): void;
  /** accepted intents so far (local authority: used for saving a replay) */
  getLog?(): { seat: number; msg: Record<string, unknown> }[];
  /** local AI support: masked view for any seat + apply an intent for another seat */
  viewFor?(seat: PlayerId): GameView;
  sendAs?(seat: PlayerId, msg: Record<string, unknown>): boolean;
  /** replay helper: rebuild this local game from scratch and apply the given log */
  replay?(log: { seat: number; msg: Record<string, unknown> }[]): void;
  /** start a fresh round with a new seed (local authority) */
  restart?(seed?: number): void;
  close(): void;
}

// ------------------------------------------------------------------ LOCAL authority (in-process)
export interface LocalHostOpts { gameId: string; seed: number; seats: number; seat: PlayerId }
export function createLocalHost(opts: LocalHostOpts, handlers: HostHandlers): EngineHost {
  const mod: GameModule | undefined = getGame(opts.gameId);
  if (!mod) throw new Error(`unknown game ${opts.gameId}`);
  const g: GameState = mod.create(opts.seed >>> 0, opts.seats);
  let closed = false;
  const emit = () => { if (!closed) handlers.onView(mod.view(g, opts.seat)); };
  handlers.onSeat?.(opts.seat);
  emit();
  return {
    seat: opts.seat,
    send(msg) {
      if (closed) return;
      // an intent is applied by the in-process authority exactly as the server would
      const err = mod.intent(g, msg, opts.seat);
      if (err) { handlers.onError?.(err); return; }
      emit();
    },
    close() { closed = true; handlers.onClose?.(); },
  };
}

// ------------------------------------------------------------------ REMOTE authority (WebSocket)
export interface RemoteHostOpts { url: string; room: string; gameId?: string; seats?: number; join?: Record<string, unknown> }
/** Minimal shape of the existing NetClient we need (structural typing — no hard import). */
interface NetLike {
  connect(): void; send(m: Record<string, unknown>): boolean; readonly open: boolean; close(): void;
}
export type NetFactory = (url: string, handlers: { onOpen?: () => void; onState?: (s: Record<string, unknown>) => void; onError?: (e: unknown) => void; onClose?: () => void }) => NetLike;

export function createRemoteHost(opts: RemoteHostOpts, handlers: HostHandlers, makeNet: NetFactory): EngineHost {
  let seat = -1;
  const net = makeNet(opts.url, {
    onOpen: () => net.send({ type: 'join', room: opts.room, ...(opts.gameId ? { game: opts.gameId } : {}), ...(opts.seats ? { seats: opts.seats } : {}), ...(opts.join ?? {}) }),
    onState: (s) => {
      const st = s as { type?: string; seat?: number; reason?: string; seats?: unknown[] };
      if (st.type === 'joined') { if (typeof st.seat === 'number') { seat = st.seat; handlers.onSeat?.(seat); } return; }
      if (st.type === 'error') { handlers.onError?.(String(st.reason ?? 'error')); return; }
      if (st.type === 'state' && st.seats) handlers.onView(s as unknown as GameView);
    },
    onError: (e) => handlers.onError?.(String((e as { reason?: string })?.reason ?? e)),
    onClose: () => handlers.onClose?.(),
  });
  net.connect();
  return {
    get seat() { return seat; },
    send(msg) { net.send({ type: 'intent', msg }); },
    close() { net.close(); },
  };
}

// ------------------------------------------------------------------ local↔remote parity helpers
/** Export a local authority's state as a serialized game (to seed a remote server / replay / save). */
export function exportLocal(g: GameState): string { return serialize(g); }
/** Import a serialized game into a fresh GameState (e.g. resume a local match elsewhere). */
export function importLocal(json: string): GameState { return deserialize(json); }


// ------------------------------------------------------------------ WASM authority (a single game.wasm)
// A downloadable logic pack: instantiate the .wasm, call its create/intent/gview ABI. This is the SAME
// EngineHost surface as Local/Remote — so the UI is identical, but the rules live in a portable binary.
export interface WasmExports {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  create(seed: number, seats: number): number;
  intent(gid: number, seat: number, msgPtr: number): number;
  gview(gid: number, seat: number): number;
  createWithDeck?(deckPtr: number, seats: number): number;
}

export function createWasmHost(instance: WebAssembly.Instance, opts: { seed: number; seats: number; seat: PlayerId }, handlers: HostHandlers): EngineHost {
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
  let gid = ex.create(opts.seed >>> 0, opts.seats);
  let closed = false;
  let seat = opts.seat;
  const curSeat = () => seat;
  const log: { seat: number; msg: Record<string, unknown> }[] = [];
  const emit = () => { if (!closed) handlers.onView(JSON.parse(dec(ex.gview(gid, seat))) as GameView); };
  handlers.onSeat?.(seat);
  emit();
  return {
    get seat() { return seat; },
    setSeat(next: PlayerId) {
      if (closed || next === seat) return;
      seat = next;
      handlers.onSeat?.(seat);
      emit();
    },
    send(msg) {
      if (closed) return;
      const rc = ex.intent(gid, seat, enc(JSON.stringify(msg)));
      if (rc !== 0) { handlers.onError?.(`intent rejected (${rc})`); return; }
      log.push({ seat, msg });
      emit();
    },
    /** Per-seat masked view (local AI seats read their own view, exactly like the server sends it). */
    viewFor(seat: PlayerId): GameView { return JSON.parse(dec(ex.gview(gid, seat))) as GameView; },
    /** Apply an intent for another local seat (local AI opponents); returns false when rejected. */
    sendAs(seat: PlayerId, msg: Record<string, unknown>): boolean {
      if (closed) return false;
      const rc = ex.intent(gid, seat, enc(JSON.stringify(msg)));
      if (rc !== 0) return false;
      log.push({ seat, msg });
      if (seat === curSeat()) emit();
      return true;
    },
    getLog() { return log.slice(); },
    replay(entries) {
      if (closed) return;
      gid = ex.create(opts.seed >>> 0, opts.seats);
      log.length = 0;
      for (const e of entries) { if (ex.intent(gid, e.seat, enc(JSON.stringify(e.msg))) === 0) log.push({ seat: e.seat, msg: e.msg }); }
      emit();
    },
    restart(seed) {
      if (closed) return;
      const nextSeed = (seed ?? Math.floor(Math.random() * 0xffffffff)) >>> 0;
      gid = ex.create(nextSeed, opts.seats);
      log.length = 0;
      emit();
    },
    close() { closed = true; handlers.onClose?.(); },
  };
}

/** Load a game .wasm (fetch URL or bytes) and wrap it as an EngineHost. Works in browser (fetch) and Node. */
export async function loadWasmGame(src: string | ArrayBuffer | Uint8Array, opts: { seed: number; seats: number; seat: PlayerId }, handlers: HostHandlers): Promise<EngineHost> {
  let bytes: ArrayBuffer | Uint8Array;
  if (typeof src === 'string') {
    const res = await fetch(src);
    bytes = await res.arrayBuffer();
  } else bytes = src;
  const imports = { env: { abort: () => { throw new Error('wasm abort'); } } };
  const { instance } = await WebAssembly.instantiate(bytes as BufferSource, imports);
  return createWasmHost(instance, opts, handlers);
}
