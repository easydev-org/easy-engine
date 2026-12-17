import { getGame } from './module.js';
import { serialize, deserialize } from '../persist.js';
export function createLocalHost(opts, handlers) {
    const mod = getGame(opts.gameId);
    if (!mod)
        throw new Error(`unknown game ${opts.gameId}`);
    const g = mod.create(opts.seed >>> 0, opts.seats);
    let closed = false;
    const emit = () => { if (!closed)
        handlers.onView(mod.view(g, opts.seat)); };
    handlers.onSeat?.(opts.seat);
    emit();
    return {
        seat: opts.seat,
        send(msg) {
            if (closed)
                return;
            // an intent is applied by the in-process authority exactly as the server would
            const err = mod.intent(g, msg, opts.seat);
            if (err) {
                handlers.onError?.(err);
                return;
            }
            emit();
        },
        close() { closed = true; handlers.onClose?.(); },
    };
}
export function createRemoteHost(opts, handlers, makeNet) {
    let seat = -1;
    const net = makeNet(opts.url, {
        onOpen: () => net.send({ type: 'join', room: opts.room, ...(opts.gameId ? { game: opts.gameId } : {}), ...(opts.seats ? { seats: opts.seats } : {}), ...(opts.join ?? {}) }),
        onState: (s) => {
            const st = s;
            if (st.type === 'joined') {
                if (typeof st.seat === 'number') {
                    seat = st.seat;
                    handlers.onSeat?.(seat);
                }
                return;
            }
            if (st.type === 'error') {
                handlers.onError?.(String(st.reason ?? 'error'));
                return;
            }
            if (st.type === 'state' && st.seats)
                handlers.onView(s);
        },
        onError: (e) => handlers.onError?.(String(e?.reason ?? e)),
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
export function exportLocal(g) { return serialize(g); }
/** Import a serialized game into a fresh GameState (e.g. resume a local match elsewhere). */
export function importLocal(json) { return deserialize(json); }
export function createWasmHost(instance, opts, handlers) {
    const ex = instance.exports;
    const mem = ex.memory;
    const enc = (s) => {
        const bytes = new TextEncoder().encode(s);
        const p = ex.alloc(4 + bytes.length);
        new DataView(mem.buffer).setUint32(p, bytes.length, true);
        new Uint8Array(mem.buffer, p + 4, bytes.length).set(bytes);
        return p;
    };
    const dec = (ptr) => {
        const len = new DataView(mem.buffer).getUint32(ptr, true);
        return new TextDecoder().decode(new Uint8Array(mem.buffer, ptr + 4, len));
    };
    const gid = ex.create(opts.seed >>> 0, opts.seats);
    let closed = false;
    const emit = () => { if (!closed)
        handlers.onView(JSON.parse(dec(ex.gview(gid, opts.seat)))); };
    handlers.onSeat?.(opts.seat);
    emit();
    return {
        seat: opts.seat,
        send(msg) {
            if (closed)
                return;
            const rc = ex.intent(gid, opts.seat, enc(JSON.stringify(msg)));
            if (rc !== 0) {
                handlers.onError?.(`intent rejected (${rc})`);
                return;
            }
            emit();
        },
        close() { closed = true; handlers.onClose?.(); },
    };
}
/** Load a game .wasm (fetch URL or bytes) and wrap it as an EngineHost. Works in browser (fetch) and Node. */
export async function loadWasmGame(src, opts, handlers) {
    let bytes;
    if (typeof src === 'string') {
        const res = await fetch(src);
        bytes = await res.arrayBuffer();
    }
    else
        bytes = src;
    const imports = { env: { abort: () => { throw new Error('wasm abort'); } } };
    const { instance } = await WebAssembly.instantiate(bytes, imports);
    return createWasmHost(instance, opts, handlers);
}
//# sourceMappingURL=host.js.map