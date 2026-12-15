export class NetClient {
    sock;
    url;
    factory;
    handlers;
    _open = false;
    /** last authoritative state received */
    state;
    constructor(url, handlers = {}, factory) {
        this.url = url;
        this.handlers = handlers;
        this.factory = factory ?? ((u) => new globalThis.WebSocket(u));
    }
    get open() { return this._open; }
    connect() {
        let sock;
        try {
            sock = this.factory(this.url);
        }
        catch (e) {
            this.handlers.onError?.(e);
            return;
        }
        this.sock = sock;
        sock.onopen = () => { this._open = true; this.handlers.onOpen?.(); };
        sock.onclose = () => { this._open = false; this.handlers.onClose?.(); };
        sock.onerror = (e) => { this.handlers.onError?.(e); };
        sock.onmessage = (e) => {
            try {
                const msg = JSON.parse(String(e.data));
                if (msg && msg.type === 'state') {
                    this.state = msg;
                    this.handlers.onState?.(this.state);
                }
            }
            catch { /* ignore malformed frames */ }
        };
    }
    /** Send a move to the server (e.g. {type:'play', card:'Fireball'}). Returns false if not open. */
    send(move) {
        if (!this.sock || !this._open)
            return false;
        this.sock.send(JSON.stringify(move));
        return true;
    }
    close() { this.sock?.close(); this._open = false; }
}
//# sourceMappingURL=net.js.map