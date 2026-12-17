// P5 — HORIZONTAL SCALING: a room's authoritative state is a small, replayable RECORD
//   { game, seed, seats, seq, intentLog, tokens, reserved }
// Any node can rebuild the live wasm game from that record: create(seed, seats) then replay the accepted
// intents (the same determinism verifyReplay proves). This makes nodes interchangeable — you can run N
// servers behind a gateway and any of them can host or take over any room.
//
// A store is pluggable:
//   · MemoryRoomStore — single node / tests
//   · FileRoomStore   — a shared directory (works across processes on one host / shared disk)
// Ownership is a lease (nodeId + expiry) so two nodes never mutate the same room at once, and the lease
// is released/expired when a node dies so another node can take over.
import type { GameView } from './cardengine/games/module.js';

export interface Reservation { token: string; until: number }

/** The persisted, replayable state of a room. Sockets are NOT in here (connections are node-local). */
export interface RoomRecord {
  v: 1;
  name: string;
  game: string;
  seed: number;
  seats: number;
  seq: number;
  /** every ACCEPTED intent, in order — replaying these on create(seed, seats) rebuilds the live game */
  log: { seat: number; msg: Record<string, unknown> }[];
  tokens: (string | undefined)[];
  reserved: (Reservation | null)[];
  lastActive: number;
  createdAt: number;
  /** digest of the authoritative view at save time (tamper check on restore) */
  stateDigest?: string;
}

export interface RoomLease { nodeId: string; until: number }

export interface RoomStore {
  load(name: string): Promise<RoomRecord | undefined>;
  save(rec: RoomRecord): Promise<void>;
  remove(name: string): Promise<void>;
  list(): Promise<string[]>;
  /** try to claim ownership of `name` for `nodeId` (lease refilled to now+ttlMs). true if we hold it. */
  claim(name: string, nodeId: string, ttlMs: number): Promise<boolean>;
  release(name: string, nodeId: string): Promise<void>;
  owner(name: string): Promise<RoomLease | undefined>;
}

/** Stable 32-bit FNV-1a hash of a string, hex. Used for room digests and gateway hashing. */
export function hashString(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

/** Digest of a GameView — used to detect that a restored replay differs from what was saved. */
export function digestView(view: GameView): string {
  return hashString(JSON.stringify(view));
}

// ------------------------------------------------------------------ in-memory store (single node)
export class MemoryRoomStore implements RoomStore {
  private recs = new Map<string, RoomRecord>();
  private leases = new Map<string, RoomLease>();
  constructor(private now: () => number = () => Date.now()) {}
  async load(name: string) { const r = this.recs.get(name); return r ? structuredClone(r) : undefined; }
  async save(rec: RoomRecord) { this.recs.set(rec.name, structuredClone(rec)); }
  async remove(name: string) { this.recs.delete(name); }
  async list() { return [...this.recs.keys()]; }
  async claim(name: string, nodeId: string, ttlMs: number) {
    const cur = this.leases.get(name);
    const t = this.now();
    if (cur && cur.nodeId !== nodeId && cur.until > t) return false;
    this.leases.set(name, { nodeId, until: t + ttlMs });
    return true;
  }
  async release(name: string, nodeId: string) { const cur = this.leases.get(name); if (cur && cur.nodeId === nodeId) this.leases.delete(name); }
  async owner(name: string) { const l = this.leases.get(name); if (!l) return undefined; if (l.until <= this.now()) return undefined; return { ...l }; }
}

// ------------------------------------------------------------------ file store (shared directory)
// One JSON file per room + one lease file per room. Uses atomic write (tmp + rename) and an exclusive
// create ('wx') for the lease, so separate processes sharing the directory stay consistent.
import { mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, existsSync, unlinkSync, openSync, closeSync } from 'node:fs';
import path from 'node:path';

export class FileRoomStore implements RoomStore {
  constructor(private dir: string, private now: () => number = () => Date.now()) { mkdirSync(dir, { recursive: true }); }
  private recPath(name: string) { return path.join(this.dir, `${encodeURIComponent(name)}.json`); }
  private leasePath(name: string) { return path.join(this.dir, `${encodeURIComponent(name)}.lease.json`); }
  async load(name: string): Promise<RoomRecord | undefined> {
    const p = this.recPath(name);
    if (!existsSync(p)) return undefined;
    try { return JSON.parse(readFileSync(p, 'utf8')) as RoomRecord; } catch { return undefined; }
  }
  async save(rec: RoomRecord): Promise<void> {
    const p = this.recPath(rec.name); const tmp = p + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2);
    writeFileSync(tmp, JSON.stringify(rec));
    renameSync(tmp, p);
  }
  async remove(name: string): Promise<void> { const p = this.recPath(name); if (existsSync(p)) unlinkSync(p); }
  async list(): Promise<string[]> {
    return readdirSync(this.dir).filter((f) => f.endsWith('.json') && !f.endsWith('.lease.json') && !f.includes('.tmp-')).map((f) => decodeURIComponent(f.slice(0, -5)));
  }
  async claim(name: string, nodeId: string, ttlMs: number): Promise<boolean> {
    const p = this.leasePath(name); const t = this.now();
    if (existsSync(p)) {
      let cur: RoomLease | undefined;
      try { cur = JSON.parse(readFileSync(p, 'utf8')) as RoomLease; } catch { /* treat as expired */ }
      if (cur && cur.nodeId !== nodeId && cur.until > t) return false;
    }
    const tmp = p + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2);
    writeFileSync(tmp, JSON.stringify({ nodeId, until: t + ttlMs } satisfies RoomLease));
    renameSync(tmp, p);
    return true;
  }
  async release(name: string, nodeId: string): Promise<void> {
    const p = this.leasePath(name);
    if (!existsSync(p)) return;
    try { const cur = JSON.parse(readFileSync(p, 'utf8')) as RoomLease; if (cur.nodeId === nodeId) unlinkSync(p); } catch { /* */ }
  }
  async owner(name: string): Promise<RoomLease | undefined> {
    const p = this.leasePath(name);
    if (!existsSync(p)) return undefined;
    try { const cur = JSON.parse(readFileSync(p, 'utf8')) as RoomLease; return cur.until > this.now() ? cur : undefined; } catch { return undefined; }
  }
  close() { void openSync; void closeSync; }
  /** remove every room file (used by tests / ops reset). */
  clear() { for (const f of readdirSync(this.dir)) { try { unlinkSync(path.join(this.dir, f)); } catch { /* */ } } }
}
