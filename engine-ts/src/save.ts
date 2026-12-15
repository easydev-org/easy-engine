// Persistence: save/load a scene (and small key/value game state) to a pluggable storage backend
// (localStorage by default, or an in-memory shim for tests/SSR). Uses a versioned envelope so stored
// data can be migrated forward safely across format changes.
import type { World } from './ecs.js';
import { serialize, deserialize, type SceneJSON } from './scene.js';

export const SAVE_VERSION = 1;

/** Minimal storage interface (localStorage-compatible). */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** A versioned save envelope. `data` is scene+state for the current version. */
export interface SaveEnvelope {
  /** schema version of the payload */
  v: number;
  /** engine-ts save format marker */
  kind: 'easy-engine-save';
  /** wall-clock save time (ms) */
  savedAt: number;
  scene: SceneJSON;
  /** arbitrary small game state (scores, flags) persisted alongside the scene */
  state?: Record<string, unknown>;
}

export interface SavePayload {
  scene: SceneJSON;
  state?: Record<string, unknown>;
}

/** In-memory storage backend (tests, SSR, or when localStorage is unavailable). */
export class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  getItem(k: string) { return this.map.has(k) ? this.map.get(k)! : null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

/** Resolve the default storage: localStorage in a browser, MemoryStorage otherwise. */
export function defaultStorage(): StorageLike {
  try {
    const ls = (globalThis as unknown as { localStorage?: StorageLike }).localStorage;
    if (ls) return ls;
  } catch { /* access can throw (privacy mode) */ }
  return new MemoryStorage();
}

/**
 * Migrate a raw parsed envelope to the current SAVE_VERSION. Unknown/newer versions are rejected
 * (returns undefined) rather than silently mis-read. Old versions are upgraded here so the on-disk
 * format can evolve without breaking saved games.
 */
export function migrate(raw: unknown): SaveEnvelope | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const e = raw as Partial<SaveEnvelope> & Record<string, unknown>;
  if (e.kind !== 'easy-engine-save') return undefined;
  let v = typeof e.v === 'number' ? e.v : 0;
  if (v > SAVE_VERSION) return undefined; // from a newer engine than we understand

  // v0 -> v1: pre-versioned saves stored the scene under `data` with no state field.
  if (v === 0) {
    const legacyScene = (e as Record<string, unknown>).data as SceneJSON | undefined;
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
    if (!e.scene || typeof e.scene !== 'object') return undefined;
    return {
      v: SAVE_VERSION,
      kind: 'easy-engine-save',
      savedAt: typeof e.savedAt === 'number' ? e.savedAt : 0,
      scene: e.scene as SceneJSON,
      state: (e.state && typeof e.state === 'object') ? (e.state as Record<string, unknown>) : undefined,
    } as SaveEnvelope;
  }
  return undefined;
}

export class SaveManager {
  constructor(private storage: StorageLike = defaultStorage(), private prefix = 'easy-engine:') {}

  private key(slot: string) { return this.prefix + slot; }

  /** Serialize the world (excluding a tag, e.g. UI) + optional state and persist under `slot`. */
  save(slot: string, world: World, opts: { state?: Record<string, unknown>; excludeTag?: string; now?: number } = {}): SaveEnvelope {
    const env: SaveEnvelope = {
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
  load(slot: string): SaveEnvelope | undefined {
    const raw = this.storage.getItem(this.key(slot));
    if (raw == null) return undefined;
    try { return migrate(JSON.parse(raw)); } catch { return undefined; }
  }

  /** Load a slot and rebuild the world in place (keeping entities tagged `keepTag`, e.g. UI). */
  loadInto(slot: string, world: World, opts: { keepTag?: string } = {}): SaveEnvelope | undefined {
    const env = this.load(slot);
    if (!env) return undefined;
    deserialize(world, env.scene, { keepTag: opts.keepTag });
    return env;
  }

  has(slot: string) { return this.storage.getItem(this.key(slot)) != null; }
  clear(slot: string) { this.storage.removeItem(this.key(slot)); }
  list(): string[] {
    // works for MemoryStorage; localStorage has no enumeration without Object.keys(localStorage)
    const out: string[] = [];
    const ls = this.storage as unknown as { length?: number; key?: (i: number) => string | null };
    if (typeof ls.length === 'number' && typeof ls.key === 'function') {
      for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k && k.startsWith(this.prefix)) out.push(k.slice(this.prefix.length)); }
    }
    return out;
  }
}
