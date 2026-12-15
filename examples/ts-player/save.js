import { serialize, deserialize } from './scene.js';
export const SAVE_VERSION = 1;
/** In-memory storage backend (tests, SSR, or when localStorage is unavailable). */
export class MemoryStorage {
    map = new Map();
    getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
    setItem(k, v) { this.map.set(k, v); }
    removeItem(k) { this.map.delete(k); }
}
/** Resolve the default storage: localStorage in a browser, MemoryStorage otherwise. */
export function defaultStorage() {
    try {
        const ls = globalThis.localStorage;
        if (ls)
            return ls;
    }
    catch { /* access can throw (privacy mode) */ }
    return new MemoryStorage();
}
/**
 * Migrate a raw parsed envelope to the current SAVE_VERSION. Unknown/newer versions are rejected
 * (returns undefined) rather than silently mis-read. Old versions are upgraded here so the on-disk
 * format can evolve without breaking saved games.
 */
export function migrate(raw) {
    if (!raw || typeof raw !== 'object')
        return undefined;
    const e = raw;
    if (e.kind !== 'easy-engine-save')
        return undefined;
    let v = typeof e.v === 'number' ? e.v : 0;
    if (v > SAVE_VERSION)
        return undefined; // from a newer engine than we understand
    // v0 -> v1: pre-versioned saves stored the scene under `data` with no state field.
    if (v === 0) {
        const legacyScene = e.data;
        return {
            v: SAVE_VERSION,
            kind: 'easy-engine-save',
            savedAt: typeof e.savedAt === 'number' ? e.savedAt : 0,
            scene: legacyScene ?? { version: 1, entities: [] },
            state: undefined,
        };
    }
    // v1 == current
    if (v === SAVE_VERSION) {
        if (!e.scene || typeof e.scene !== 'object')
            return undefined;
        return {
            v: SAVE_VERSION,
            kind: 'easy-engine-save',
            savedAt: typeof e.savedAt === 'number' ? e.savedAt : 0,
            scene: e.scene,
            state: (e.state && typeof e.state === 'object') ? e.state : undefined,
        };
    }
    return undefined;
}
export class SaveManager {
    storage;
    prefix;
    constructor(storage = defaultStorage(), prefix = 'easy-engine:') {
        this.storage = storage;
        this.prefix = prefix;
    }
    key(slot) { return this.prefix + slot; }
    /** Serialize the world (excluding a tag, e.g. UI) + optional state and persist under `slot`. */
    save(slot, world, opts = {}) {
        const env = {
            v: SAVE_VERSION,
            kind: 'easy-engine-save',
            savedAt: opts.now ?? Date.now(),
            scene: serialize(world, { excludeTag: opts.excludeTag }),
            state: opts.state,
        };
        this.storage.setItem(this.key(slot), JSON.stringify(env));
        return env;
    }
    /** Load a slot, migrating as needed. Returns undefined if absent or unreadable. */
    load(slot) {
        const raw = this.storage.getItem(this.key(slot));
        if (raw == null)
            return undefined;
        try {
            return migrate(JSON.parse(raw));
        }
        catch {
            return undefined;
        }
    }
    /** Load a slot and rebuild the world in place (keeping entities tagged `keepTag`, e.g. UI). */
    loadInto(slot, world, opts = {}) {
        const env = this.load(slot);
        if (!env)
            return undefined;
        deserialize(world, env.scene, { keepTag: opts.keepTag });
        return env;
    }
    has(slot) { return this.storage.getItem(this.key(slot)) != null; }
    clear(slot) { this.storage.removeItem(this.key(slot)); }
    list() {
        // works for MemoryStorage; localStorage has no enumeration without Object.keys(localStorage)
        const out = [];
        const ls = this.storage;
        if (typeof ls.length === 'number' && typeof ls.key === 'function') {
            for (let i = 0; i < ls.length; i++) {
                const k = ls.key(i);
                if (k && k.startsWith(this.prefix))
                    out.push(k.slice(this.prefix.length));
            }
        }
        return out;
    }
}
//# sourceMappingURL=save.js.map