const imports = { env: { abort: () => { throw new Error('wasm abort'); } } };
function encInto(ex, mem, s) {
    const bytes = new TextEncoder().encode(s);
    const p = ex.alloc(4 + bytes.length);
    new DataView(mem.buffer).setUint32(p, bytes.length, true);
    new Uint8Array(mem.buffer, p + 4, bytes.length).set(bytes);
    return p;
}
function decFrom(mem, ptr) {
    const len = new DataView(mem.buffer).getUint32(ptr, true);
    return new TextDecoder().decode(new Uint8Array(mem.buffer, ptr + 4, len));
}
/** Build a GameModule that instantiates a FRESH wasm instance per match from a precompiled Module. */
export function wasmGameModule(compiled, meta) {
    return {
        id: meta.id, title: meta.title, minSeats: meta.minSeats, maxSeats: meta.maxSeats,
        create(seed, seats) {
            const instance = new WebAssembly.Instance(compiled, imports);
            const ex = instance.exports;
            const mem = ex.memory;
            const gid = ex.create(seed >>> 0, seats);
            const g = { wasm: { ex, mem, gid }, replay: [] };
            return g;
        },
        view(g, viewer) {
            const h = g.wasm;
            const seat = viewer === null ? 0 : viewer;
            return JSON.parse(decFrom(h.mem, h.ex.gview(h.gid, seat)));
        },
        intent(g, msg, seat) {
            const h = g.wasm;
            const rc = h.ex.intent(h.gid, seat, encInto(h.ex, h.mem, JSON.stringify(msg)));
            if (rc !== 0)
                return `rejected(${rc})`;
            g.replay.push({ seat, msg }); // authoritative log (re-derivable)
            return undefined;
        },
    };
}
/** Async helper: compile pack bytes, then wrap. (Compile once — every room instantiates cheaply.) */
export async function loadWasmModule(bytes, meta) {
    const compiled = await WebAssembly.compile(bytes);
    return wasmGameModule(compiled, meta);
}
/** Wrap an already-instantiated single instance (one match per module — for tests / single-room clients). */
export function singleInstanceModule(instance, meta) {
    let handle;
    return {
        id: meta.id, title: meta.title, minSeats: meta.minSeats, maxSeats: meta.maxSeats,
        create(seed, seats) {
            const ex = instance.exports;
            const mem = ex.memory;
            const gid = ex.create(seed >>> 0, seats);
            handle = { wasm: { ex, mem, gid }, replay: [] };
            return handle;
        },
        view(g, viewer) {
            const h = g.wasm;
            return JSON.parse(decFrom(h.mem, h.ex.gview(h.gid, viewer === null ? 0 : viewer)));
        },
        intent(g, msg, seat) {
            const h = g.wasm;
            const rc = h.ex.intent(h.gid, seat, encInto(h.ex, h.mem, JSON.stringify(msg)));
            if (rc !== 0)
                return `rejected(${rc})`;
            g.replay.push({ seat, msg });
            return undefined;
        },
    };
}
/** Anti-cheat: replay the server's authoritative intent log on a FRESH wasm instance and return the view. */
export async function verifyReplay(wasmBytes, seed, seats, log) {
    const { instance } = await WebAssembly.instantiate(wasmBytes, imports);
    const ex = instance.exports;
    const mem = ex.memory;
    const gid = ex.create(seed >>> 0, seats);
    for (const { seat, msg } of log)
        ex.intent(gid, seat, encInto(ex, mem, JSON.stringify(msg)));
    return JSON.parse(decFrom(mem, ex.gview(gid, 0)));
}
//# sourceMappingURL=wasm-module.js.map