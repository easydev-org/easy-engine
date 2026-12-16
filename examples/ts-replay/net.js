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
        sock.onopen = () => { this._open = true; this.attempt = 0; this.handlers.onOpen?.(); };
        sock.onclose = () => {
            this._open = false;
            this.handlers.onClose?.();
            if (!this.intentionallyClosed)
                this.scheduleReconnect();
        };
        sock.onerror = (e) => { this.handlers.onError?.(e); };
        sock.onmessage = (e) => {
            let msg;
            try {
                msg = JSON.parse(String(e.data));
            }
            catch {
                this.handlers.onError?.(new Error('malformed frame'));
                return;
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
        // other typed frames (e.g. 'joined', 'error') are still delivered to onState so the game can react
        // (set room/seat, surface server errors) — they do NOT overwrite `state`.
        if (type === 'joined' || type === 'error') {
            if (type === 'error')
                this.handlers.onError?.(msg.reason);
            this.handlers.onState?.(msg);
            return true;
        }
        this.handlers.onError?.(new Error('non-state frame'));
        return false;
    }
    clearRetry() { if (this.retryTimer !== undefined) {
        this.sched.clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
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
        this.sock.send(JSON.stringify(move));
        return true;
    }
    close() { this.intentionallyClosed = true; this.clearRetry(); this.sock?.close(); this._open = false; }
}
//# sourceMappingURL=net.js.map