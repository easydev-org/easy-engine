// Minimal server-authoritative network client. The engine is frontend-only; the server owns the rules.
// This connects over WebSocket, sends moves, and applies authoritative JSON state into a callback (which
// games wire into World.data / UI). No DOM assumption beyond WebSocket (present in browsers + Node 22).
import { encodeIntent, decodeView, frameKind, FRAME_VIEW } from './net-codec.js';
export type NetState = Record<string, unknown>;
export interface NetHandlers {
  /** authoritative state pushed by the server ({type:'state', ...}) */
  onState?: (state: NetState) => void;
  /** connection lifecycle */
  onOpen?: () => void;
  onClose?: () => void;
  onError?: (err: unknown) => void;
}

export type WebSocketLike = {
  readyState: number;
  send(data: string | Uint8Array): void;
  close(): void;
  onopen: ((e: unknown) => void) | null;
  onclose: ((e: unknown) => void) | null;
  onerror: ((e: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
};

export type WSFactory = (url: string) => WebSocketLike;
/** Scheduler for reconnect backoff (injectable for deterministic tests). */
export type Scheduler = { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };

export interface NetOptions {
  /** validate a parsed state frame; return false to reject it (routed to onError, state unchanged) */
  validateState?: (state: NetState) => boolean;
  /** automatically reconnect on close with exponential backoff */
  autoReconnect?: boolean;
  /** first backoff delay in ms (default 500); doubles each attempt, capped at maxBackoffMs */
  baseBackoffMs?: number;
  /** backoff cap in ms (default 30000) */
  maxBackoffMs?: number;
  /** jitter fraction [0,1): the delay is multiplied by (1 - jitter*rng()) to de-synchronise clients
   * (default 0 = no jitter). Use ~0.2-0.5 in practice. */
  jitter?: number;
  /** RNG for jitter in [0,1) — injectable for deterministic tests (default Math.random) */
  rng?: () => number;
  /** if set, close+reconnect when no frame arrives for this many ms (dead-link watchdog; 0/undefined=off) */
  stallTimeoutMs?: number;
  /** negotiate BINARY frames with the server (send intents + receive views as compact binary, P2). */
  binary?: boolean;
}

export class NetClient {
  private sock: WebSocketLike | undefined;
  private url: string;
  private factory: WSFactory;
  private handlers: NetHandlers;
  private opts: NetOptions;
  private sched: Scheduler;
  private _open = false;
  private retryTimer: unknown = undefined;
  private attempt = 0;
  private intentionallyClosed = false;
  private stallTimer: unknown = undefined;
  private sawFrameSinceArm = false;
  /** last authoritative state received */
  state: NetState | undefined;

  constructor(url: string, handlers: NetHandlers = {}, factory?: WSFactory, opts: NetOptions = {}, sched?: Scheduler) {
    this.url = url;
    this.handlers = handlers;
    this.opts = opts;
    this.factory = factory ?? ((u) => new (globalThis as unknown as { WebSocket: new (url: string) => WebSocketLike }).WebSocket(u));
    this.sched = sched ?? (globalThis as unknown as Scheduler);
  }

  get open(): boolean { return this._open; }
  /** current reconnect attempt count (0 = not retrying) */
  get reconnectAttempts(): number { return this.attempt; }

  connect(): void {
    this.intentionallyClosed = false;
    this.clearRetry();
    let sock: WebSocketLike;
    try { sock = this.factory(this.url); } catch (e) { this.handlers.onError?.(e); this.scheduleReconnect(); return; }
    this.sock = sock;
    sock.onopen = () => { this._open = true; this.attempt = 0; this.sawFrameSinceArm = false; this.armStall(); this.handlers.onOpen?.(); };
    sock.onclose = () => {
      this._open = false;
      this.clearStall();
      this.handlers.onClose?.();
      if (!this.intentionallyClosed) this.scheduleReconnect();
    };
    sock.onerror = (e) => { this.handlers.onError?.(e); };
    sock.onmessage = (e) => {
      this.sawFrameSinceArm = true;
      let msg: unknown;
      const data = e.data;
      if (data instanceof Uint8Array || data instanceof ArrayBuffer) {
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
        if (frameKind(bytes) === FRAME_VIEW) { try { msg = decodeView(bytes); } catch (err) { this.handlers.onError?.(err); return; } }
        else { try { msg = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(bytes)); } catch { this.handlers.onError?.(new Error('malformed frame')); return; } }
      } else {
        try { msg = JSON.parse(String(data)); } catch { this.handlers.onError?.(new Error('malformed frame')); return; }
      }
      this.handleMessage(msg);
    };
  }

  /** Validate and apply a parsed server message. Invalid frames are rejected (onError) and never applied. */
  handleMessage(msg: unknown): boolean {
    if (!msg || typeof msg !== 'object' || typeof (msg as { type?: unknown }).type !== 'string') {
      this.handlers.onError?.(new Error('malformed frame'));
      return false;
    }
    const type = (msg as { type: string }).type;
    // authoritative state frames update `state` and reach onState (with optional validation)
    if (type === 'state') {
      const state = msg as NetState;
      if (this.opts.validateState && !this.opts.validateState(state)) {
        this.handlers.onError?.(new Error('state failed validation'));
        return false;
      }
      this.state = state;
      this.handlers.onState?.(state);
      return true;
    }
    // any OTHER typed frame (joined/error/log/delta/…) is delivered to onState so the game can react;
    // only 'state' overwrites `this.state`. Server errors additionally surface via onError.
    if (type === 'error') this.handlers.onError?.((msg as { reason?: string }).reason);
    this.handlers.onState?.(msg as NetState);
    return true;
  }

  private clearRetry() { if (this.retryTimer !== undefined) { this.sched.clearTimeout(this.retryTimer); this.retryTimer = undefined; } }

  /** Arm the dead-link watchdog: if no frame arrives for stallTimeoutMs, drop and reconnect. */
  private armStall() {
    this.clearStall();
    const ms = this.opts.stallTimeoutMs ?? 0;
    if (!ms) return;
    this.stallTimer = this.sched.setTimeout(() => {
      if (!this._open) return;
      if (!this.sawFrameSinceArm) {
        try { this.sock?.close(); } catch { /* ignore */ } // onclose -> scheduleReconnect
      } else { this.sawFrameSinceArm = false; this.armStall(); }
    }, ms);
  }
  private clearStall() { if (this.stallTimer !== undefined) { this.sched.clearTimeout(this.stallTimer); this.stallTimer = undefined; } }

  private scheduleReconnect() {
    if (!this.opts.autoReconnect || this.intentionallyClosed) return;
    const base = this.opts.baseBackoffMs ?? 500;
    const cap = this.opts.maxBackoffMs ?? 30000;
    let delay = Math.min(cap, base * Math.pow(2, this.attempt));
    const jitter = this.opts.jitter ?? 0;
    if (jitter > 0) {
      const rng = this.opts.rng ?? Math.random;
      delay = delay * (1 - Math.min(0.999, jitter) * rng());
    }
    this.attempt++;
    this.clearRetry();
    this.retryTimer = this.sched.setTimeout(() => { this.retryTimer = undefined; this.connect(); }, delay);
  }

  /** Send a move to the server (e.g. {type:'play', card:'Fireball'}). Returns false if not open. */
  send(move: NetState): boolean {
    if (!this.sock || !this._open) return false;
    // binary negotiated + this is a plain intent → send a compact binary intent frame
    if (this.opts.binary && move && move.type === 'intent' && move.msg) { this.sock.send(encodeIntent(move.msg as Record<string, unknown>)); return true; }
    // when joining/spectating with binary negotiated, advertise it so the server replies in binary
    if (this.opts.binary && (move?.type === 'join' || move?.type === 'spectate')) { this.sock.send(JSON.stringify({ ...move, binary: true })); return true; }
    this.sock.send(JSON.stringify(move));
    return true;
  }

  close(): void { this.intentionallyClosed = true; this.clearRetry(); this.sock?.close(); this._open = false; }
}
