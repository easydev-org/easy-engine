// P5 — HORIZONTAL SCALING: a room's authoritative state is a replayable RECORD
//   { game, seed, seats, seq, events[], seats/tokens }
// Any node can rebuild the live wasm game from it: create(seed, seats) then replay the accepted intents.
//
// DATA MODEL (normalised — JSON only where it is genuinely free-form):
//   rooms  (name PK, game, seed, seats, seq, last_active, created_at, state_digest)
//   leases (name PK, node_id, until)                              -- ownership, atomic takeover
//   seats  (room_name, seat, token, reserved_until, PK(room_name,seat))
//   events (room_name, ord, seat, msg JSON, PK(room_name,ord))    -- append-only intent log (msg is game-defined)
//
// ONE ORM LAYER: Drizzle ORM with the same query code for both dialects. SQLite (node:sqlite via sqlite-proxy)
// and PostgreSQL (pg via pg-proxy) differ only in the schema column types (integer vs bigint, text-json vs
// jsonb); every query below (select/insert/upsert/conditional update) is shared.
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { drizzle as drizzleSqlite } from 'drizzle-orm/sqlite-proxy';
import { sqliteTable, text as stext, integer as sinteger, primaryKey as spk } from 'drizzle-orm/sqlite-core';
import { drizzle as drizzlePgProxy } from 'drizzle-orm/pg-proxy';
import { pgTable, text as ptext, bigint as pbigint, integer as pinteger, jsonb, primaryKey as ppk } from 'drizzle-orm/pg-core';
import { eq, and, or, lte, asc, sql } from 'drizzle-orm';
import type { GameView } from './cardengine/games/module.js';

export interface Reservation { token: string; until: number }

/** The persisted, replayable state of a room (logical shape; stored normalised across 3 tables). */
export interface RoomRecord {
  v: 1;
  name: string;
  game: string;
  seed: number;
  seats: number;
  seq: number;
  /** every ACCEPTED intent, in order — replaying these on create(seed, seats) rebuilds the live game */
  log: { seat: number; msg: Record<string, unknown> }[];
  tokens: (string | null | undefined)[];
  /** display name per seat (from the session that took the seat), for the room/lobby UI */
  names?: (string | null)[];
  reserved: (Reservation | null)[];
  /** bot id per seat (null = human/empty); set by the room host via the addBot control frame */
  bots?: (string | null)[];
  /** seat of the room host (the first human to join; may add/remove AI seats) */
  host?: number;
  lastActive: number;
  createdAt: number;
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
export function digestView(view: GameView): string { return hashString(JSON.stringify(view)); }

// ------------------------------------------------------------------ Drizzle schemas (one per dialect)
const sRooms = sqliteTable('rooms', {
  name: stext('name').primaryKey(), game: stext('game').notNull(), seed: sinteger('seed').notNull(), seats: sinteger('seats').notNull(),
  seq: sinteger('seq').notNull(), lastActive: sinteger('last_active').notNull(), createdAt: sinteger('created_at').notNull(), stateDigest: stext('state_digest'), names: stext('names'), bots: stext('bots'), host: sinteger('host'),
});
const sLeases = sqliteTable('leases', { name: stext('name').primaryKey(), nodeId: stext('node_id').notNull(), until: sinteger('until').notNull() });
const sSeats = sqliteTable('seats', {
  roomName: stext('room_name').notNull(), seat: sinteger('seat').notNull(), token: stext('token'), reservedUntil: sinteger('reserved_until'),
}, (t) => ({ pk: spk({ columns: [t.roomName, t.seat] }) }));
const sEvents = sqliteTable('events', {
  roomName: stext('room_name').notNull(), ord: sinteger('ord').notNull(), seat: sinteger('seat').notNull(), msg: stext('msg', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
}, (t) => ({ pk: spk({ columns: [t.roomName, t.ord] }) }));

const pRooms = pgTable('rooms', {
  name: ptext('name').primaryKey(), game: ptext('game').notNull(), seed: pbigint('seed', { mode: 'number' }).notNull(), seats: pinteger('seats').notNull(),
  seq: pinteger('seq').notNull(), lastActive: pbigint('last_active', { mode: 'number' }).notNull(), createdAt: pbigint('created_at', { mode: 'number' }).notNull(), stateDigest: ptext('state_digest'), names: ptext('names'), bots: ptext('bots'), host: pinteger('host'),
});
const pLeases = pgTable('leases', { name: ptext('name').primaryKey(), nodeId: ptext('node_id').notNull(), until: pbigint('until', { mode: 'number' }).notNull() });
const pSeats = pgTable('seats', {
  roomName: ptext('room_name').notNull(), seat: pinteger('seat').notNull(), token: ptext('token'), reservedUntil: pbigint('reserved_until', { mode: 'number' }),
}, (t) => ({ pk: ppk({ columns: [t.roomName, t.seat] }) }));
const pEvents = pgTable('events', {
  roomName: ptext('room_name').notNull(), ord: pinteger('ord').notNull(), seat: pinteger('seat').notNull(), msg: jsonb('msg').$type<Record<string, unknown>>().notNull(),
}, (t) => ({ pk: ppk({ columns: [t.roomName, t.ord] }) }));

/** The two dialect bundles — identical table names/columns, dialect-specific types. */
const SQLITE_SCHEMA = { rooms: sRooms, leases: sLeases, seats: sSeats, events: sEvents };
const PG_SCHEMA = { rooms: pRooms, leases: pLeases, seats: pSeats, events: pEvents };

// A minimal structural view of the two Drizzle DBs (their query builders are the same shape).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = any;

/** Shared store built on ONE set of Drizzle queries; the dialect only supplies `db` + its tables. */
class DrizzleRoomStore implements RoomStore {
  protected db!: AnyDb;
  protected T: typeof SQLITE_SCHEMA | typeof PG_SCHEMA = SQLITE_SCHEMA;
  constructor(protected now: () => number = () => Date.now()) {}
  protected init(_s: unknown): void { /* overridden by subclasses */ }

  async load(name: string): Promise<RoomRecord | undefined> {
    const T = this.T;
    const room = (await this.db.select().from(T.rooms).where(eq(T.rooms.name, name)))[0];
    if (!room) return undefined;
    const seatRows = await this.db.select().from(T.seats).where(eq(T.seats.roomName, name)).orderBy(asc(T.seats.seat));
    const eventRows = await this.db.select().from(T.events).where(eq(T.events.roomName, name)).orderBy(asc(T.events.ord));
    const tokens: (string | null | undefined)[] = [];
    const reserved: (Reservation | null)[] = [];
    for (const s of seatRows) {
      tokens.push(s.token ?? null);
      reserved.push(s.reservedUntil != null ? { token: String(s.token ?? ''), until: Number(s.reservedUntil) } : null);
    }
    for (let i = seatRows.length; i < room.seats; i++) { tokens.push(null); reserved.push(null); }
    let names: (string | null)[] | undefined;
    try { if (room.names) names = JSON.parse(String(room.names)) as (string | null)[]; } catch { /* */ }
    let bots: (string | null)[] | undefined;
    try { if (room.bots) bots = JSON.parse(String(room.bots)) as (string | null)[]; } catch { /* */ }
    return {
      v: 1, name: room.name, game: room.game, seed: Number(room.seed), seats: Number(room.seats), seq: Number(room.seq),
      log: eventRows.map((e: { seat: number; msg: Record<string, unknown> }) => ({ seat: e.seat, msg: e.msg })),
      tokens, reserved: reserved.slice(0, room.seats), lastActive: Number(room.lastActive), createdAt: Number(room.createdAt),
      ...(room.stateDigest != null ? { stateDigest: room.stateDigest } : {}),
      ...(names ? { names } : {}), ...(bots ? { bots } : {}),
      ...(room.host != null ? { host: Number(room.host) } : {}),
    };
  }

  async save(rec: RoomRecord): Promise<void> {
    const T = this.T;
    const namesJson = rec.names ? JSON.stringify(rec.names) : null;
    const botsJson = rec.bots ? JSON.stringify(rec.bots) : null;
    const host = rec.host ?? null;
    await this.db.insert(T.rooms).values({
      name: rec.name, game: rec.game, seed: rec.seed, seats: rec.seats, seq: rec.seq,
      lastActive: rec.lastActive, createdAt: rec.createdAt, stateDigest: rec.stateDigest ?? null, names: namesJson, bots: botsJson, host,
    }).onConflictDoUpdate({
      target: T.rooms.name,
      set: { game: rec.game, seed: rec.seed, seats: rec.seats, seq: rec.seq, lastActive: rec.lastActive, stateDigest: rec.stateDigest ?? null, names: namesJson, bots: botsJson, host },
    });
    for (let i = 0; i < rec.seats; i++) {
      const tok = rec.tokens[i] ?? null;
      const res = rec.reserved[i] ?? null;
      const values = { roomName: rec.name, seat: i, token: tok, reservedUntil: res ? res.until : null };
      await this.db.insert(T.seats).values(values).onConflictDoUpdate({ target: [T.seats.roomName, T.seats.seat], set: { token: tok, reservedUntil: values.reservedUntil } });
    }
    // events are append-only: insert only the new tail; if the log shrank (restart) replace it
    const existing = await this.db.select({ ord: T.events.ord }).from(T.events).where(eq(T.events.roomName, rec.name));
    if (existing.length > rec.log.length) {
      await this.db.delete(T.events).where(eq(T.events.roomName, rec.name));
      existing.length = 0;
    }
    for (let i = existing.length; i < rec.log.length; i++) {
      const e = rec.log[i]!;
      await this.db.insert(T.events).values({ roomName: rec.name, ord: i, seat: e.seat, msg: e.msg }).onConflictDoNothing();
    }
  }

  async remove(name: string): Promise<void> {
    const T = this.T;
    await this.db.delete(T.events).where(eq(T.events.roomName, name));
    await this.db.delete(T.seats).where(eq(T.seats.roomName, name));
    await this.db.delete(T.rooms).where(eq(T.rooms.name, name));
  }

  async list(): Promise<string[]> {
    const T = this.T;
    const rows = await this.db.select({ name: T.rooms.name }).from(T.rooms);
    return rows.map((r: { name: string }) => String(r.name));
  }

  async claim(name: string, nodeId: string, ttlMs: number): Promise<boolean> {
    const T = this.T;
    const t = this.now(); const until = t + ttlMs;
    // conditional UPDATE (only if we own it or the lease has expired) — row locks serialise claimers
    const updated = await this.db.update(T.leases).set({ nodeId, until })
      .where(and(eq(T.leases.name, name), or(eq(T.leases.nodeId, nodeId), lte(T.leases.until, t)))).returning({ name: T.leases.name });
    if (updated.length > 0) return true;
    // no row to update / not ours: try to create a fresh lease; a PK conflict means someone else won
    const inserted = await this.db.insert(T.leases).values({ name, nodeId, until }).onConflictDoNothing().returning({ name: T.leases.name });
    return inserted.length > 0;
  }

  async release(name: string, nodeId: string): Promise<void> {
    const T = this.T;
    await this.db.delete(T.leases).where(and(eq(T.leases.name, name), eq(T.leases.nodeId, nodeId)));
  }

  async owner(name: string): Promise<RoomLease | undefined> {
    const T = this.T;
    const row = (await this.db.select().from(T.leases).where(eq(T.leases.name, name)))[0];
    if (!row || Number(row.until) <= this.now()) return undefined;
    return { nodeId: String(row.nodeId), until: Number(row.until) };
  }
}

// ------------------------------------------------------------------ SQLite (node:sqlite via sqlite-proxy)
export class SqliteRoomStore extends DrizzleRoomStore {
  private raw: DatabaseSync;
  constructor(location: string, now: () => number = () => Date.now()) {
    super(now);
    this.T = SQLITE_SCHEMA;
    this.raw = new DatabaseSync(location);
    // busy_timeout FIRST (concurrent first-open), then WAL for reader/writer concurrency
    try { this.raw.exec('PRAGMA busy_timeout = 5000;'); } catch { /* */ }
    try { this.raw.exec('PRAGMA journal_mode = WAL;'); } catch { /* :memory: has no WAL */ }
    const ddl = [
      `CREATE TABLE IF NOT EXISTS rooms (name TEXT PRIMARY KEY, game TEXT NOT NULL, seed INTEGER NOT NULL, seats INTEGER NOT NULL, seq INTEGER NOT NULL, last_active INTEGER NOT NULL, created_at INTEGER NOT NULL, state_digest TEXT, names TEXT, bots TEXT, host INTEGER)`,
      `CREATE TABLE IF NOT EXISTS leases (name TEXT PRIMARY KEY, node_id TEXT NOT NULL, until INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS seats (room_name TEXT NOT NULL, seat INTEGER NOT NULL, token TEXT, reserved_until INTEGER, PRIMARY KEY (room_name, seat))`,
      `CREATE TABLE IF NOT EXISTS events (room_name TEXT NOT NULL, ord INTEGER NOT NULL, seat INTEGER NOT NULL, msg TEXT NOT NULL, PRIMARY KEY (room_name, ord))`,
    ];
    for (const stmt of ddl) {
      for (let attempt = 0; ; attempt++) {
        try { this.raw.exec(stmt); break; } catch (e) {
          if (attempt >= 20 || !/locked|busy/i.test(String(e))) throw e;
          const t0 = Date.now(); while (Date.now() - t0 < 50) { /* brief spin */ }
        }
      }
    }
    // migrate older DBs: add the names column if it is missing
    try {
      const cols = this.raw.prepare('PRAGMA table_info(rooms)').all() as { name: string }[];
      if (!cols.some((c) => c.name === 'names')) this.raw.exec('ALTER TABLE rooms ADD COLUMN names TEXT');
      if (!cols.some((c) => c.name === 'bots')) this.raw.exec('ALTER TABLE rooms ADD COLUMN bots TEXT');
      if (!cols.some((c) => c.name === 'host')) this.raw.exec('ALTER TABLE rooms ADD COLUMN host INTEGER');
    } catch { /* */ }
    this.db = drizzleSqlite(async (sqlText: string, params: unknown[], method: string) => {
      const stmt = this.raw.prepare(sqlText);
      const args = params as (string | number | null)[];
      if (method === 'run') { stmt.run(...args); return { rows: [] }; }
      if (method === 'get') { const r = stmt.get(...args) as Record<string, unknown> | undefined; return { rows: r ? [Object.values(r)] : [] }; }
      const rows = (stmt.all(...args) as Record<string, unknown>[]).map((r) => Object.values(r));
      return { rows };
    });
  }
  close(): void { try { this.raw.close(); } catch { /* */ } }
}

// ------------------------------------------------------------------ PostgreSQL (pg via pg-proxy)
/** Minimal shape we need from a pg Pool (real `pg.Pool` or pg-mem adapter). */
export interface PgQueryable { query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>; end?(): Promise<void> }

export class PgRoomStore extends DrizzleRoomStore {
  private pool: PgQueryable;
  private ownsPool: boolean;
  private ready: Promise<void> | undefined;
  constructor(poolOrDsn: PgQueryable | string, now: () => number = () => Date.now()) {
    super(now);
    this.T = PG_SCHEMA;
    if (typeof poolOrDsn === 'string') {
      const { Pool } = createRequirePg();
      this.pool = new Pool({ connectionString: poolOrDsn }) as unknown as PgQueryable;
      this.ownsPool = true;
    } else { this.pool = poolOrDsn; this.ownsPool = false; }
    // all Drizzle queries go through pg-proxy → pool.query (identical query code to SQLite)
    this.db = drizzlePgProxy(async (sqlText: string, params: unknown[]) => {
      const r = await this.pool.query(sqlText, params);
      return { rows: (r.rows ?? []).map((row) => Object.values(row)) };
    });
  }
  private ensure(): Promise<void> { if (!this.ready) this.ready = this.initSchema().catch((e) => { this.ready = undefined; throw e; }); return this.ready; }
  private async initSchema(): Promise<void> {
    // probe first (skip DDL when the schema exists — many nodes can start at once)
    try {
      await this.pool.query('SELECT name FROM rooms LIMIT 0');
      await this.pool.query('SELECT name FROM leases LIMIT 0');
      await this.pool.query('SELECT room_name FROM seats LIMIT 0');
      await this.pool.query('SELECT room_name FROM events LIMIT 0');
      return;
    } catch { /* not initialised */ }
    const ddl = [
      `CREATE TABLE IF NOT EXISTS rooms (name TEXT PRIMARY KEY, game TEXT NOT NULL, seed BIGINT NOT NULL, seats INTEGER NOT NULL, seq INTEGER NOT NULL, last_active BIGINT NOT NULL, created_at BIGINT NOT NULL, state_digest TEXT, names TEXT, bots TEXT, host INTEGER)`,
      `CREATE TABLE IF NOT EXISTS leases (name TEXT PRIMARY KEY, node_id TEXT NOT NULL, until BIGINT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS seats (room_name TEXT NOT NULL, seat INTEGER NOT NULL, token TEXT, reserved_until BIGINT, PRIMARY KEY (room_name, seat))`,
      `CREATE TABLE IF NOT EXISTS events (room_name TEXT NOT NULL, ord INTEGER NOT NULL, seat INTEGER NOT NULL, msg JSONB NOT NULL, PRIMARY KEY (room_name, ord))`,
    ];
    for (const stmt of ddl) await this.pool.query(stmt);
  }
  // ensure schema exists before the shared query code runs
  override async load(name: string) { await this.ensure(); return super.load(name); }
  override async save(rec: RoomRecord) { await this.ensure(); return super.save(rec); }
  override async remove(name: string) { await this.ensure(); return super.remove(name); }
  override async list() { await this.ensure(); return super.list(); }
  override async claim(name: string, nodeId: string, ttlMs: number) { await this.ensure(); return super.claim(name, nodeId, ttlMs); }
  override async release(name: string, nodeId: string) { await this.ensure(); return super.release(name, nodeId); }
  override async owner(name: string) { await this.ensure(); return super.owner(name); }
  async close(): Promise<void> { if (this.ownsPool) { try { if (this.pool.end) await this.pool.end(); } catch { /* */ } } this.ready = undefined; }
}

function createRequirePg(): { Pool: new (cfg: { connectionString: string }) => unknown } {
  const req = createRequire(import.meta.url);
  return req('pg') as { Pool: new (cfg: { connectionString: string }) => unknown };
}

/** Open the room database from a DSN: ':memory:' (default) / a file path → SQLite; postgres:// → PostgreSQL. */
export function roomDb(location = process.env.ROOM_DB || ':memory:'): RoomStore {
  if (/^postgres(ql)?:\/\//i.test(location)) return new PgRoomStore(location);
  return new SqliteRoomStore(location);
}
