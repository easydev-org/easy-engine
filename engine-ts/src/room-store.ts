// P5 — HORIZONTAL SCALING: a room's authoritative state is a small, replayable RECORD
//   { game, seed, seats, seq, intentLog, tokens, reserved }
// Any node can rebuild the live wasm game from that record: create(seed, seats) then replay the accepted
// intents. This makes nodes interchangeable — you can run N servers behind a gateway and any of them can
// host or take over any room.
//
// ONE storage model: a SQL database behind the RoomStore interface.
//   · roomDb(':memory:')        → SQLite in-memory (tests / single process)
//   · roomDb('/path/x.db')      → SQLite file (persistent; shared across processes on one host, WAL mode)
//   · roomDb('postgres://…')    → PostgreSQL (PgRoomStore; a cluster is shared by all nodes)
// Ownership is a lease (nodeId + expiry) enforced inside the DB (atomic conditional upsert), so two nodes
// never mutate the same room at once; a dead node's lease expires and another can take over.
// No ORM: two tables and a handful of fixed parameterised SQL statements.
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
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
  close?(): void | Promise<void>;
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

function rowToRecord(row: Record<string, unknown>): RoomRecord {
  const log = typeof row.log === 'string' ? JSON.parse(row.log) : row.log;
  const tokens = typeof row.tokens === 'string' ? JSON.parse(row.tokens) : row.tokens;
  const reserved = typeof row.reserved === 'string' ? JSON.parse(row.reserved) : row.reserved;
  return {
    v: 1, name: String(row.name), game: String(row.game), seed: Number(row.seed), seats: Number(row.seats),
    seq: Number(row.seq), log, tokens, reserved, lastActive: Number(row.last_active), createdAt: Number(row.created_at),
    ...(row.state_digest != null ? { stateDigest: String(row.state_digest) } : {}),
  };
}

// ------------------------------------------------------------------ SQLite (node:sqlite, zero deps)
export class SqliteRoomStore implements RoomStore {
  private db: DatabaseSync;
  constructor(location: string, private now: () => number = () => Date.now()) {
    this.db = new DatabaseSync(location);
    // busy_timeout FIRST: when two processes open a new DB at the same instant, one must wait for the
    // other's schema transaction instead of failing with "database is locked".
    try { this.db.exec('PRAGMA busy_timeout = 5000;'); } catch { /* */ }
    try { this.db.exec('PRAGMA journal_mode = WAL;'); } catch { /* :memory: has no WAL */ }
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
    return row ? rowToRecord(row) : undefined;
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
  async remove(name: string): Promise<void> { this.db.prepare('DELETE FROM rooms WHERE name = ?').run(name); }
  async list(): Promise<string[]> { return (this.db.prepare('SELECT name FROM rooms').all() as { name: string }[]).map((r) => String(r.name)); }
  async claim(name: string, nodeId: string, ttlMs: number): Promise<boolean> {
    const t = this.now();
    const res = this.db.prepare(`INSERT INTO leases(name,node_id,until) VALUES (?,?,?)
      ON CONFLICT(name) DO UPDATE SET node_id=excluded.node_id, until=excluded.until
      WHERE leases.node_id=excluded.node_id OR leases.until <= ?`)
      .run(name, nodeId, t + ttlMs, t);
    return Number(res.changes) > 0;
  }
  async release(name: string, nodeId: string): Promise<void> { this.db.prepare('DELETE FROM leases WHERE name = ? AND node_id = ?').run(name, nodeId); }
  async owner(name: string): Promise<RoomLease | undefined> {
    const row = this.db.prepare('SELECT node_id, until FROM leases WHERE name = ?').get(name) as { node_id: string; until: number } | undefined;
    if (!row || Number(row.until) <= this.now()) return undefined;
    return { nodeId: String(row.node_id), until: Number(row.until) };
  }
  close(): void { try { this.db.close(); } catch { /* */ } }
}

// ------------------------------------------------------------------ PostgreSQL (pg Pool; cluster-shared)
/** Minimal shape we need from a pg Pool (real `pg.Pool` or pg-mem adapter) — keeps tests driver-agnostic. */
export interface PgQueryable { query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>; end?(): Promise<void> }

export class PgRoomStore implements RoomStore {
  private pool: PgQueryable;
  private ready: Promise<void> | undefined;
  /** true only when we created the pool from a DSN (so only then do we end it on close). */
  private ownsPool: boolean;
  constructor(poolOrDsn: PgQueryable | string, private now: () => number = () => Date.now()) {
    if (typeof poolOrDsn === 'string') {
      // lazy require so SQLite-only deployments never need `pg` loaded
      const { Pool } = createRequirePg();
      this.pool = new Pool({ connectionString: poolOrDsn }) as unknown as PgQueryable;
      this.ownsPool = true;
    } else { this.pool = poolOrDsn; this.ownsPool = false; }
  }
  /** Lazy: connect/initialise on the first operation (constructing a store does no I/O). */
  private ensure(): Promise<void> { if (!this.ready) this.ready = this.init().catch((e) => { this.ready = undefined; throw e; }); return this.ready; }
  private async init(): Promise<void> {
    // If the schema already exists, skip DDL (cheap + avoids needless locks / emulator quirks when many
    // nodes start at once). Otherwise create it, one statement per query() call.
    try { await this.pool.query('SELECT name FROM rooms LIMIT 0'); await this.pool.query('SELECT name FROM leases LIMIT 0'); return; } catch { /* not initialised yet */ }
    await this.pool.query(`CREATE TABLE IF NOT EXISTS rooms (
      name TEXT PRIMARY KEY, game TEXT NOT NULL, seed BIGINT NOT NULL, seats INTEGER NOT NULL,
      seq INTEGER NOT NULL, log JSONB NOT NULL, tokens JSONB NOT NULL, reserved JSONB NOT NULL,
      last_active BIGINT NOT NULL, created_at BIGINT NOT NULL, state_digest TEXT
    )`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leases (
      name TEXT PRIMARY KEY, node_id TEXT NOT NULL, until BIGINT NOT NULL
    )`);
  }
  async load(name: string): Promise<RoomRecord | undefined> {
    await this.ensure();
    const res = await this.pool.query('SELECT * FROM rooms WHERE name = $1', [name]);
    return res.rows[0] ? rowToRecord(res.rows[0]) : undefined;
  }
  async save(rec: RoomRecord): Promise<void> {
    await this.ensure();
    await this.pool.query(`INSERT INTO rooms(name,game,seed,seats,seq,log,tokens,reserved,last_active,created_at,state_digest)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT(name) DO UPDATE SET
        game=EXCLUDED.game, seed=EXCLUDED.seed, seats=EXCLUDED.seats, seq=EXCLUDED.seq, log=EXCLUDED.log,
        tokens=EXCLUDED.tokens, reserved=EXCLUDED.reserved, last_active=EXCLUDED.last_active,
        state_digest=EXCLUDED.state_digest`,
      [rec.name, rec.game, rec.seed, rec.seats, rec.seq, JSON.stringify(rec.log), JSON.stringify(rec.tokens),
        JSON.stringify(rec.reserved), rec.lastActive, rec.createdAt, rec.stateDigest ?? null]);
  }
  async remove(name: string): Promise<void> { await this.ready; await this.pool.query('DELETE FROM rooms WHERE name = $1', [name]); }
  async list(): Promise<string[]> { await this.ready; const res = await this.pool.query('SELECT name FROM rooms'); return res.rows.map((r) => String(r.name)); }
  async claim(name: string, nodeId: string, ttlMs: number): Promise<boolean> {
    await this.ensure();
    const t = this.now();
    // Atomic across all connections/nodes with no dialect tricks:
    //   1) UPDATE the row only if we own it or the lease expired (row lock serializes claimers).
    //   2) If nothing was updated, INSERT a fresh lease; a concurrent claimer's PRIMARY KEY violation means
    //      someone else won, so we return false.
    const until = t + ttlMs;
    const upd = await this.pool.query(`UPDATE leases SET node_id=$2, until=$3 WHERE name=$1 AND (node_id=$2 OR until <= $4)`, [name, nodeId, until, t]);
    if (Number(upd.rowCount ?? 0) > 0) return true;
    try {
      await this.pool.query('INSERT INTO leases(name,node_id,until) VALUES ($1,$2,$3)', [name, nodeId, until]);
      return true;
    } catch { return false; }
  }
  async release(name: string, nodeId: string): Promise<void> { await this.ensure(); await this.pool.query('DELETE FROM leases WHERE name = $1 AND node_id = $2', [name, nodeId]); }
  async owner(name: string): Promise<RoomLease | undefined> {
    await this.ensure();
    const res = await this.pool.query('SELECT node_id, until FROM leases WHERE name = $1', [name]);
    const row = res.rows[0];
    if (!row || Number(row.until) <= this.now()) return undefined;
    return { nodeId: String(row.node_id), until: Number(row.until) };
  }
  async close(): Promise<void> { if (this.ownsPool) { try { if (this.pool.end) await this.pool.end(); } catch { /* */ } } this.ready = undefined; }
}

function createRequirePg(): { Pool: new (cfg: { connectionString: string }) => unknown } {
  // indirect require so a browser/SQLite-only build never bundles `pg`
  const req = createRequire(import.meta.url);
  return req('pg') as { Pool: new (cfg: { connectionString: string }) => unknown };
}

/** Open the room database from a DSN: ':memory:' (default) / a file path → SQLite; postgres:// → PostgreSQL. */
export function roomDb(location = process.env.ROOM_DB || ':memory:'): RoomStore {
  if (/^postgres(ql)?:\/\//i.test(location)) return new PgRoomStore(location);
  return new SqliteRoomStore(location);
}
