// P5 — HORIZONTAL SCALING: a room's authoritative state is a small, replayable RECORD
//   { game, seed, seats, seq, intentLog, tokens, reserved }
// Any node can rebuild the live wasm game from that record: create(seed, seats) then replay the accepted
// intents. This makes nodes interchangeable — you can run N servers behind a gateway and any of them can
// host or take over any room.
//
// ONE storage model: a SQL database (SQLite via Node's built-in node:sqlite — zero native deps).
//   · roomDb(':memory:')  → in-memory DB (tests / single process)
//   · roomDb('/path/x.db') → file DB (persistent; shared across processes on one host, WAL mode)
//   · roomDb('postgres://…') → any SQL DB behind the same tiny interface (swap the driver)
// Ownership is a lease (nodeId + expiry) enforced inside the DB (atomic upsert + conditional update), so
// two nodes never mutate the same room at once; a dead node's lease expires and another can take over.
import { DatabaseSync } from 'node:sqlite';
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
  close?(): void;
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

/** The only store implementation: SQLite (node:sqlite). `:memory:` or a file path. */
export class SqliteRoomStore implements RoomStore {
  private db: DatabaseSync;
  constructor(location: string, private now: () => number = () => Date.now()) {
    this.db = new DatabaseSync(location);
    // busy_timeout FIRST: when two processes open a new DB at the same instant, one must wait for the
    // other's schema transaction instead of failing with "database is locked".
    try { this.db.exec('PRAGMA busy_timeout = 5000;'); } catch { /* */ }
    // WAL lets a second process read while the first writes.
    try { this.db.exec('PRAGMA journal_mode = WAL;'); } catch { /* :memory: has no WAL */ }
    // schema (retry on "database is locked" in case another process is initialising concurrently)
    const schema = `
      CREATE TABLE IF NOT EXISTS rooms (
        name TEXT PRIMARY KEY, game TEXT NOT NULL, seed INTEGER NOT NULL, seats INTEGER NOT NULL,
        seq INTEGER NOT NULL, log TEXT NOT NULL, tokens TEXT NOT NULL, reserved TEXT NOT NULL,
        last_active INTEGER NOT NULL, created_at INTEGER NOT NULL, state_digest TEXT
      );
      CREATE TABLE IF NOT EXISTS leases (
        name TEXT PRIMARY KEY, node_id TEXT NOT NULL, until INTEGER NOT NULL
      );
    `;
    for (let attempt = 0; ; attempt++) {
      try { this.db.exec(schema); break; } catch (e) {
        if (attempt >= 20 || !/locked|busy/i.test(String(e))) throw e;
        const t0 = Date.now(); while (Date.now() - t0 < 50) { /* brief spin */ }
      }
    }
  }

  async load(name: string): Promise<RoomRecord | undefined> {
    const row = this.db.prepare('SELECT * FROM rooms WHERE name = ?').get(name) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      v: 1, name: String(row.name), game: String(row.game), seed: Number(row.seed), seats: Number(row.seats),
      seq: Number(row.seq), log: JSON.parse(String(row.log)), tokens: JSON.parse(String(row.tokens)),
      reserved: JSON.parse(String(row.reserved)), lastActive: Number(row.last_active), createdAt: Number(row.created_at),
      ...(row.state_digest != null ? { stateDigest: String(row.state_digest) } : {}),
    };
  }

  async save(rec: RoomRecord): Promise<void> {
    this.db.prepare(`INSERT INTO rooms(name,game,seed,seats,seq,log,tokens,reserved,last_active,created_at,state_digest)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(name) DO UPDATE SET
        game=excluded.game, seed=excluded.seed, seats=excluded.seats, seq=excluded.seq, log=excluded.log,
        tokens=excluded.tokens, reserved=excluded.reserved, last_active=excluded.last_active,
        state_digest=excluded.state_digest`)
      .run(rec.name, rec.game, rec.seed, rec.seats, rec.seq, JSON.stringify(rec.log),
        JSON.stringify(rec.tokens), JSON.stringify(rec.reserved), rec.lastActive, rec.createdAt, rec.stateDigest ?? null);
  }

  async remove(name: string): Promise<void> {
    this.db.prepare('DELETE FROM rooms WHERE name = ?').run(name);
  }

  async list(): Promise<string[]> {
    return (this.db.prepare('SELECT name FROM rooms').all() as { name: string }[]).map((r) => String(r.name));
  }

  async claim(name: string, nodeId: string, ttlMs: number): Promise<boolean> {
    const t = this.now();
    // atomic: insert, or update only if we already own it or the previous lease has expired
    const res = this.db.prepare(`INSERT INTO leases(name,node_id,until) VALUES (?,?,?)
      ON CONFLICT(name) DO UPDATE SET node_id=excluded.node_id, until=excluded.until
      WHERE leases.node_id=excluded.node_id OR leases.until <= ?`)
      .run(name, nodeId, t + ttlMs, t);
    return Number(res.changes) > 0;
  }

  async release(name: string, nodeId: string): Promise<void> {
    this.db.prepare('DELETE FROM leases WHERE name = ? AND node_id = ?').run(name, nodeId);
  }

  async owner(name: string): Promise<RoomLease | undefined> {
    const row = this.db.prepare('SELECT node_id, until FROM leases WHERE name = ?').get(name) as { node_id: string; until: number } | undefined;
    if (!row) return undefined;
    if (Number(row.until) <= this.now()) return undefined;
    return { nodeId: String(row.node_id), until: Number(row.until) };
  }

  close(): void { try { this.db.close(); } catch { /* */ } }
}

/** Open the room database. `:memory:` by default (tests/single node), a file path for persistence/sharing. */
export function roomDb(location = process.env.ROOM_DB || ':memory:'): SqliteRoomStore {
  return new SqliteRoomStore(location);
}
