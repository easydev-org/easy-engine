// Minimal server-authoritative network client. The engine is frontend-only; the server owns the rules.
// This connects over WebSocket, sends moves, and applies authoritative JSON state into a callback (which
// games wire into World.data / UI). No DOM assumption beyond WebSocket (present in browsers + Node 22).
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
  send(data: string): void;
  close(): void;
  onopen: ((e: unknown) => void) | null;
  onclose: ((e: unknown) => void) | null;
  onerror: ((e: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
};

export type WSFactory = (url: string) => WebSocketLike;

export class NetClient {
  private sock: WebSocketLike | undefined;
  private url: string;
  private factory: WSFactory;
  private handlers: NetHandlers;
  private _open = false;
  /** last authoritative state received */
  state: NetState | undefined;

  constructor(url: string, handlers: NetHandlers = {}, factory?: WSFactory) {
    this.url = url;
    this.handlers = handlers;
    this.factory = factory ?? ((u) => new (globalThis as unknown as { WebSocket: new (url: string) => WebSocketLike }).WebSocket(u));
  }

  get open(): boolean { return this._open; }

  connect(): void {
    let sock: WebSocketLike;
    try { sock = this.factory(this.url); } catch (e) { this.handlers.onError?.(e); return; }
    this.sock = sock;
    sock.onopen = () => { this._open = true; this.handlers.onOpen?.(); };
    sock.onclose = () => { this._open = false; this.handlers.onClose?.(); };
    sock.onerror = (e) => { this.handlers.onError?.(e); };
    sock.onmessage = (e) => {
      try {
        const msg = JSON.parse(String(e.data));
        if (msg && msg.type === 'state') {
          this.state = msg as NetState;
          this.handlers.onState?.(this.state);
        }
      } catch { /* ignore malformed frames */ }
    };
  }

  /** Send a move to the server (e.g. {type:'play', card:'Fireball'}). Returns false if not open. */
  send(move: NetState): boolean {
    if (!this.sock || !this._open) return false;
    this.sock.send(JSON.stringify(move));
    return true;
  }

  close(): void { this.sock?.close(); this._open = false; }
}
