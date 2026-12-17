// Minimal server-authoritative network client. The engine is frontend-only; the server owns the rules.
// This connects over WebSocket, sends moves, and applies authoritative JSON state into a callback (which
// games wire into World.data / UI). No DOM assumption beyond WebSocket (present in browsers + Node 22).
import { encodeIntent, decodeView, frameKind, FRAME_VIEW } from './net-codec.js';
export class NetClient {
    sock;
    url;
    factory;
    handlers;
    opts;
    sched;
    _open = false;
    retryTimer = undefined;
    attempt = 0;
    intentionallyClosed = false;
    stallTimer = undefined;
    sawFrameSinceArm = false;
    /** last authoritative state received */
    state;
    constructor(url, handlers = {}, factory, opts = {}, sched) {
        this.url = url;
        this.handlers = handlers;
        this.opts = opts;
        this.factory = factory ?? ((u) => new globalThis.WebSocket(u));
        this.sched = sched ?? globalThis;
    }
    get open() { return this._open; }
    /** current reconnect attempt count (0 = not retrying) */
    get reconnectAttempts() { return this.attempt; }
    connect() {
        this.intentionallyClosed = false;
        this.clearRetry();
        let sock;
        try {
            sock = this.factory(this.url);
        }
        catch (e) {
            this.handlers.onError?.(e);
            this.scheduleReconnect();
            return;
        }
        this.sock = sock;
        sock.onopen = () => { this._open = true; this.attempt = 0; this.sawFrameSinceArm = false; this.armStall(); this.handlers.onOpen?.(); };
        sock.onclose = () => {
            this._open = false;
            this.clearStall();
            this.handlers.onClose?.();
            if (!this.intentionallyClosed)
                this.scheduleReconnect();
        };
        sock.onerror = (e) => { this.handlers.onError?.(e); };
        sock.onmessage = (e) => {
            this.sawFrameSinceArm = true;
            let msg;
            const data = e.data;
            if (data instanceof Uint8Array || data instanceof ArrayBuffer) {
                const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
                if (frameKind(bytes) === FRAME_VIEW) {
                    try {
                        msg = decodeView(bytes);
                    }
                    catch (err) {
                        this.handlers.onError?.(err);
                        return;
                    }
                }
                else {
                    try {
                        msg = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(bytes));
                    }
                    catch {
                        this.handlers.onError?.(new Error('malformed frame'));
                        return;
                    }
                }
            }
            else {
                try {
                    msg = JSON.parse(String(data));
                }
                catch {
                    this.handlers.onError?.(new Error('malformed frame'));
                    return;
                }
            }
            this.handleMessage(msg);
        };
    }
    /** Validate and apply a parsed server message. Invalid frames are rejected (onError) and never applied. */
    handleMessage(msg) {
        if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
            this.handlers.onError?.(new Error('malformed frame'));
            return false;
        }
        const type = msg.type;
        // authoritative state frames update `state` and reach onState (with optional validation)
        if (type === 'state') {
            const state = msg;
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
        if (type === 'error')
            this.handlers.onError?.(msg.reason);
        this.handlers.onState?.(msg);
        return true;
    }
    clearRetry() { if (this.retryTimer !== undefined) {
        this.sched.clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
    } }
    /** Arm the dead-link watchdog: if no frame arrives for stallTimeoutMs, drop and reconnect. */
    armStall() {
        this.clearStall();
        const ms = this.opts.stallTimeoutMs ?? 0;
        if (!ms)
            return;
        this.stallTimer = this.sched.setTimeout(() => {
            if (!this._open)
                return;
            if (!this.sawFrameSinceArm) {
                try {
                    this.sock?.close();
                }
                catch { /* ignore */ } // onclose -> scheduleReconnect
            }
            else {
                this.sawFrameSinceArm = false;
                this.armStall();
            }
        }, ms);
    }
    clearStall() { if (this.stallTimer !== undefined) {
        this.sched.clearTimeout(this.stallTimer);
        this.stallTimer = undefined;
    } }
    scheduleReconnect() {
        if (!this.opts.autoReconnect || this.intentionallyClosed)
            return;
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
    send(move) {
        if (!this.sock || !this._open)
            return false;
        // binary negotiated + this is a plain intent → send a compact binary intent frame
        if (this.opts.binary && move && move.type === 'intent' && move.msg) {
            this.sock.send(encodeIntent(move.msg));
            return true;
        }
        // when joining/spectating with binary negotiated, advertise it so the server replies in binary
        if (this.opts.binary && (move?.type === 'join' || move?.type === 'spectate')) {
            this.sock.send(JSON.stringify({ ...move, binary: true }));
            return true;
        }
        this.sock.send(JSON.stringify(move));
        return true;
    }
    close() { this.intentionallyClosed = true; this.clearRetry(); this.sock?.close(); this._open = false; }
}
//# sourceMappingURL=net.js.map