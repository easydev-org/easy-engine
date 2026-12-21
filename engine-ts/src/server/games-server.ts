// Generic authoritative multiplayer server for ALL card games. One server hosts any GameModule (here: the
// .wasm packs), so every game gets rooms + reconnect + per-seat views + spectator with no per-game code.
//
// P5 — HORIZONTAL SCALING
// A room's authoritative state is a small replayable record {game, seed, seats, seq, intentLog, tokens}
// kept in a SQL DB (SQLite; ':memory:' or a file path — one model). Any node can rebuild the live
// wasm game from that record (create(seed, seats) + replay the accepted intents — the same determinism
// verifyReplay proves), so servers are interchangeable and a room can be taken over by another node.
// Ownership is a short lease (nodeId + ttl) so two nodes never mutate the same room; dead nodes' leases
// expire and another node can take over. Rooms with no connections are reaped after a TTL (no leak).
//
// Wire protocol: BINARY frames only (net-codec): view / intent / control.
//   client -> control: join|spectate {room, game?, seats?, seed?, token?}
//                      intent msg (intent frame) | restart | audit | verify
//   server -> view:    {type:'state', seq, ...GameView}
//             control: {type:'joined'|'error'|'audit'|'verify'|...}
//
// Run: node dist/server/games-server.js   env: PORT, GAMES_PACK_DIR, ROOM_DB, ROOM_TTL_MS,
//                                              ROOM_EXPIRE_MS, NODE_ID, LEASE_TTL_MS.
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import http from 'node:http';
import { createReadStream, statSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getGame, listGames, type GameModule } from '../cardengine/games/module.js';
import { registerWasmPacks } from '../cardengine/games/wasm-registry.js';
import type { GameState, PlayerId } from '../cardengine/core.js';
import { encodeView, encodeControl, decodeIntent, decodeControl, frameKind, FRAME_INTENT, FRAME_CONTROL } from '../net-codec.js';
import { RateLimiter, AuditLog } from '../hardening.js';
import { roomDb, digestView, hashString, type RoomStore, type RoomRecord, type Reservation } from '../room-store.js';
import { candidatesForView, type ActionEvent } from '../cardengine/ai/observation.js';
import { buildEvent } from '../cardengine/ai/events.js';
import { pickHeuristicAction } from '../cardengine/ai/bots.js';

const GRACE_MS = Number(process.env.REJOIN_GRACE_MS) || 30000;

// Same-origin static serving: when GAMES_STATIC_DIR is set (e.g. examples/ts-games), the server also
// serves the web app on the same origin as the WebSocket and /rooms — no CORS needed, and clients can use
// the same origin by default. (CORS headers stay for cross-origin / LAN use.)
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml', '.map': 'application/json', '.css': 'text/css', '.ico': 'image/x-icon' };

interface Room {
  name: string; game: GameModule; g: GameState;
  /** replayable record kept in sync with the live game (this is what migrates between nodes) */
  rec: RoomRecord;
  seats: (WebSocket | undefined)[];
  spectators: Set<WebSocket>;
  seq: number;
  lastActive: number;
  maxSeats: number;
  audit: AuditLog;
  /** seat that created the room (may add/remove AI seats); -1 until the first human joins */
  host: number;
  /** bot id per seat (null = human/empty). Bot seats act automatically once the table is full. */
  bots: (string | null)[];
  /** generic accepted-action history (for AI hints that look at the last play, e.g. 斗地主) */
  events: ActionEvent[];
  /** re-entrancy guard for the bot runner */
  botRunning: boolean;
  /** pending AI think timer (one bot move per tick, paced like a human thinking) */
  botTimer?: ReturnType<typeof setTimeout>;
}

const BOT_NAMES: Record<string, string> = { heuristic: 'AI·启发式', random: 'AI·随机', search: 'AI·搜索' };

function send(sock: WebSocket, data: Uint8Array) { try { sock.send(data as never); } catch { /* */ } }
/** Last action per seat from the room's event history (generic, no per-game code). */
function lastPlaysOf(r: Room): { seat: number; items?: { name?: string; rank?: string; suit?: string; kind?: string }[]; text?: string }[] {
  const by = new Map<number, { seat: number; items?: { name?: string; rank?: string; suit?: string; kind?: string }[]; text?: string }>();
  for (const e of r.events.slice(-40)) {
    const t = String(e.type);
    if (e.items && e.items.length) by.set(e.seat, { seat: e.seat, items: e.items.map((c) => ({ name: c.name, rank: c.rank, suit: c.suit, kind: c.kind })) });
    else if (t === 'pass') by.set(e.seat, { seat: e.seat, text: '不出' });
    else if (t === 'bid' || t === 'bid1' || t === 'bid2' || t === 'bid3') by.set(e.seat, { seat: e.seat, text: t === 'bid' ? '叫分' : t.replace('bid', '') + '分' });
    else if (t === 'draw') by.set(e.seat, { seat: e.seat, text: '摸牌' });
    else if (t === 'play' || t === 'discard' || t === 'use') by.set(e.seat, { seat: e.seat, text: '出牌' });
    else by.set(e.seat, { seat: e.seat, text: t });
  }
  return [...by.values()];
}
function viewFrame(r: Room, seat: PlayerId | null): Uint8Array { return encodeView({ type: 'state', seq: r.seq, ...r.game.view(r.g, seat), lastPlays: lastPlaysOf(r) }); }
function control(sock: WebSocket, o: Record<string, unknown>) { send(sock, encodeControl(o)); }
function membersOf(r: Room) {
  return r.seats.map((sock, i) => {
    const bot = r.bots[i] ?? null;
    const joined = !!sock || !!r.rec.reserved[i] || !!bot;
    return { seat: i, name: r.rec.names?.[i] ?? `P${i + 1}`, online: !!sock || !!bot, joined, bot, host: i === r.host };
  });
}
/** true when every seat is taken by a human (online or reserved) or a bot. */
function tableFull(r: Room): boolean { return r.seats.every((sock, i) => !!sock || !!r.rec.reserved[i] || !!r.bots[i]); }
function broadcast(r: Room) {
  for (let s = 0; s < r.seats.length; s++) { const sock = r.seats[s]; if (sock) { send(sock, viewFrame(r, s)); control(sock, { type: 'room', room: r.name, game: r.game.id, seats: r.maxSeats, members: membersOf(r) }); } }
  for (const w of r.spectators) { send(w, viewFrame(r, null)); control(w, { type: 'room', room: r.name, game: r.game.id, seats: r.maxSeats, members: membersOf(r) }); }
}

/** Make a fresh Room object around a GameState (shared by join/match/rebuild). */
function makeRoom(name: string, mod: GameModule, g: GameState, rec: RoomRecord, seq: number, lastActive: number): Room {
  const n = rec.seats;
  const bots: (string | null)[] = Array.from({ length: n }, (_, i) => rec.bots?.[i] ?? null);
  const host = typeof rec.host === 'number' ? rec.host : (rec.tokens.findIndex((t, i) => !!t && !bots[i]) >= 0 ? rec.tokens.findIndex((t, i) => !!t && !bots[i]) : -1);
  return { name, game: mod, g, rec, seats: new Array(n).fill(undefined), spectators: new Set(), seq, lastActive, maxSeats: n, audit: new AuditLog(Number(process.env.AUDIT_CAP) || 10000), host, bots, events: [], botRunning: false };
}

/** Apply one intent (human or bot) on a room: record it in the replayable record + event history.
 *  Returns the rule error string, or undefined when accepted. Does NOT broadcast. */
function applyRoomIntent(r: Room, seat: PlayerId, msg: Record<string, unknown>): string | undefined {
  let preView: ReturnType<GameModule['view']> | undefined;
  try { preView = r.game.view(r.g, seat); } catch { /* */ }
  const err = r.game.intent(r.g, msg, seat);
  if (err) return err;
  r.rec.log.push({ seat, msg });
  r.events.push(buildEvent(preView, seat, msg));
  if (r.events.length > 400) r.events.splice(0, r.events.length - 400);
  r.seq++; r.lastActive = Date.now();
  return undefined;
}

/** Seats that must act now (same generic rule as the AI GameEnv: prompted seats, else the turn actor). */
function actingSeats(r: Room): number[] {
  const out: number[] = [];
  let probe: ReturnType<GameModule['view']> | undefined;
  for (let s = 0; s < r.maxSeats; s++) {
    let v: ReturnType<GameModule['view']>;
    try { v = r.game.view(r.g, s); } catch { continue; }
    if (s === 0) probe = v;
    if (!v.over && v.prompt?.yours) out.push(s);
  }
  if (out.length) return out;
  const actor = probe?.turn?.actor;
  if (probe && !probe.over && typeof actor === 'number' && actor >= 0 && actor < r.maxSeats) return [actor];
  return out;
}

/** Apply ONE AI seat move (the seat that must act now). Returns true when an intent was accepted. */
function botStep(r: Room): boolean {
  if (r.botRunning) return false;
  if (!r.bots.some(Boolean)) return false;
  if (!tableFull(r)) return false; // the game only starts when the table is full
  r.botRunning = true;
  try {
    if (r.game.view(r.g, 0).over) return false;
    const actors = actingSeats(r);
    if (!actors.length) return false;
    const botSeat = actors.find((s) => !!r.bots[s]);
    if (botSeat === undefined) return false;
    const view = r.game.view(r.g, botSeat);
    const cands = candidatesForView(view, r.game.id, r.events);
    if (!cands.length) return false;
    const pick = pickHeuristicAction(view, cands, r.events, r.game.id);
    if (!pick) return false;
    let err = applyRoomIntent(r, botSeat, pick.action);
    if (err) {
      // hint candidate rejected by the rules (e.g. 斗地主 combo that can't beat the last play): try others
      for (const cand of cands) {
        if (cand.key === pick.key) continue;
        err = applyRoomIntent(r, botSeat, cand.action);
        if (!err) return true;
      }
      return false;
    }
    return true;
  } finally { r.botRunning = false; }
}

function defaultPackDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const rel of ['../../wasm-poc/wasm-packs', '../../../wasm-poc/wasm-packs']) {
    const p = path.resolve(here, rel);
    if (existsSync(p)) return p;
  }
  return 'wasm-packs';
}

export interface GamesServerOpts {
  /** room DB (SQLite). Default: ROOM_DB (':memory:' unless set to a file path). */
  store?: RoomStore;
  /** this node's identity for room leases */
  nodeId?: string;
  /** reap rooms with no connections after this long (ms) */
  roomTtlMs?: number;
  /** delete expired room records from the store after this long (ms) */
  roomExpireMs?: number;
  /** how long a node owns a room before another node may take it over */
  leaseTtlMs?: number;
  /** directory to serve the static web app from (same origin as the ws + /rooms); default GAMES_STATIC_DIR */
  staticDir?: string;
  /** delay between AI seat moves in ms (default BOT_DELAY_MS env or 5000) */
  botDelayMs?: number;
}

export function createGamesServer(port = Number(process.env.PORT) || 8096, opts: GamesServerOpts = {}) {
  const nodeId = opts.nodeId ?? process.env.NODE_ID ?? `node-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const store: RoomStore = opts.store ?? roomDb(process.env.ROOM_DB || ':memory:');
  const roomTtlMs = opts.roomTtlMs ?? (Number(process.env.ROOM_TTL_MS) || 30 * 60_000);
  const roomExpireMs = opts.roomExpireMs ?? (Number(process.env.ROOM_EXPIRE_MS) || 24 * 3600_000);
  const leaseTtlMs = opts.leaseTtlMs ?? (Number(process.env.LEASE_TTL_MS) || 60_000);
  const staticDir = opts.staticDir ?? process.env.GAMES_STATIC_DIR ?? '';

  // Load .wasm packs BEFORE accepting connections (no async race).
  const packDir = process.env.GAMES_PACK_DIR || defaultPackDir();
  const packsLoaded = registerWasmPacks(packDir).then((ids) => { if (ids.length) console.log('loaded wasm packs: ' + ids.join(',')); }).catch(() => { /* none */ });

  const rooms = new Map<string, Room>();
  /** MATCHMAKING QUEUE: per game id, sockets waiting for a full table. When enough players are queued,
   *  a room is created, seats are reserved with tokens, and each player gets {type:'matched', room, seat,
   *  token}. The client then navigates to the room (join with token) — the queue connection closes. */
  const queues = new Map<string, { sock: WebSocket; name: string; seats: number }[]>();
  function queuedCount(game: string): number { return (queues.get(game) ?? []).length; }
  function removeFromQueues(sock: WebSocket): void {
    for (const [game, list] of queues) {
      const i = list.findIndex((q) => q.sock === sock);
      if (i >= 0) { list.splice(i, 1); if (!list.length) queues.delete(game); }
    }
  }
  function queueInfo(game: string): Record<string, unknown> {
    const mod = getGame(game);
    const need = mod ? Math.max(mod.minSeats, 1) : 2;
    return { type: 'queue', game, waiting: queuedCount(game), need };
  }
  async function enqueue(sock: WebSocket, gameId: string, name: string, seats?: number): Promise<void> {
    const mod = getGame(gameId);
    if (!mod) { control(sock, { type: 'error', reason: `unknown game ${gameId}` }); return; }
    // table size = requested seats clamped to the game's range (default: min seats, so a queue fills fast)
    const need = Math.max(mod.minSeats, Math.min(mod.maxSeats, Number(seats) || mod.minSeats));
    removeFromQueues(sock);
    let list = queues.get(gameId);
    if (!list) { list = []; queues.set(gameId, list); }
    if (!list.some((q) => q.sock === sock)) list.push({ sock, name: name || 'P', seats: need });
    // tell everyone waiting in this queue (each player sees waiting/need for their chosen table size)
    for (const q of list) control(q.sock, { type: 'queue', game: gameId, waiting: list.length, need: q.seats });
    // match when enough players wanting the same table size are waiting
    const sameSize = list.filter((q) => q.seats === need);
    if (sameSize.length < need) return;
    // enough players: pop the first `need` players wanting this size, create a matched room, reserve seats
    const players = sameSize.slice(0, need);
    const popped = list.filter((q) => !players.includes(q));
    if (!popped.length) queues.delete(gameId); else queues.set(gameId, popped);
    for (const q of popped) control(q.sock, { type: 'queue', game: gameId, waiting: popped.filter((x) => x.seats === q.seats).length, need: q.seats });
    const roomName = 'match-' + Math.random().toString(36).slice(2, 8);
    const seed = (Math.random() * 0xffffffff) >>> 0 || 1;
    const wantSeats = need;
    const got = await store.claim(roomName, nodeId, leaseTtlMs).catch(() => true);
    if (!got) { for (const p of players) control(p.sock, { type: 'error', reason: 'match failed' }); return; }
    const rec: RoomRecord = { v: 1, name: roomName, game: gameId, seed, seats: wantSeats, seq: 0, log: [], tokens: new Array(wantSeats).fill(undefined), names: new Array(wantSeats).fill(null), reserved: new Array(wantSeats).fill(null), lastActive: Date.now(), createdAt: Date.now() };
    const r: Room = makeRoom(roomName, mod, mod.create(seed, wantSeats), rec, 0, Date.now());
    for (let i = 0; i < players.length; i++) {
      const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
      rec.tokens[i] = token; rec.reserved[i] = { token, until: Date.now() + 60_000 };
      rec.names![i] = players[i]!.name.slice(0, 24);
      control(players[i]!.sock, { type: 'matched', room: roomName, game: gameId, seat: i, token, seats: wantSeats });
    }
    rooms.set(roomName, r);
    await store.save(recordOf(r));
  }

  /** Rebuild the live game from a stored record (create + replay), verify the digest, adopt it. */
  function rebuild(rec: RoomRecord): Room | undefined {
    const mod = getGame(rec.game);
    if (!mod) return undefined;
    const g = mod.create(rec.seed >>> 0, rec.seats);
    for (const { seat, msg } of rec.log) mod.intent(g, msg, seat);
    const view = mod.view(g, 0);
    if (rec.stateDigest && digestView(view) !== rec.stateDigest) {
      console.warn(`room ${rec.name}: restored digest mismatch (record may be stale/tampered)`);
    }
    return makeRoom(rec.name, mod, g, rec, rec.seq, rec.lastActive);
  }
  /** Pacing: AI seats act one move per tick after a short think delay, so humans can follow the play.
  *  Each bot move is saved + broadcast like a human intent. */
  const BOT_DELAY_MS = opts.botDelayMs ?? Number(process.env.BOT_DELAY_MS ?? 5000);
  function scheduleBots(r: Room, delay = BOT_DELAY_MS): void {
    if (r.botTimer) return;
    if (!r.bots.some(Boolean)) return;
    r.botTimer = setTimeout(() => {
      r.botTimer = undefined;
      if (!botStep(r)) return; // human's turn or game over: stop until the next intent wakes the bots
      void store.save(recordOf(r)).catch(() => { /* */ });
      broadcast(r);
      scheduleBots(r, BOT_DELAY_MS);
    }, delay);
  }

  function recordOf(r: Room): RoomRecord {
    r.rec.seq = r.seq; r.rec.lastActive = r.lastActive;
    r.rec.stateDigest = digestView(r.game.view(r.g, 0));
    r.rec.bots = r.bots.slice();
    r.rec.host = r.host;
    return r.rec;
  }

  const server = http.createServer((req, res) => {
    const url = (req.url || '/').split('?')[0];
    // allow the static shell (a different origin/port) to read the public room list
    res.setHeader('access-control-allow-origin', '*');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    if (url === '/games') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(listGames())); return; }
    if (url === '/queues') {
      const list = [...queues.entries()].map(([game, arr]) => ({ game, waiting: arr.length, need: getGame(game)?.minSeats ?? 2 }));
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(list)); return;
    }
    if (url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, node: nodeId, rooms: rooms.size })); return; }
    if (staticDir) {
      // serve the static app on the same origin (path traversal guarded)
      const rel = url === '/' ? '/shell.html' : url;
      const target = path.resolve(staticDir, '.' + rel);
      if (target.startsWith(path.resolve(staticDir)) && existsSync(target) && statSync(target).isFile()) {
        const ext = path.extname(target).toLowerCase();
        if (ext === '.html') {
          // mark HTML served by the game server so the shell knows /rooms + same-origin websocket are available
          const html = readFileSync(target, 'utf8').replace('</head>', '<script>window.__EASY_SERVER__=1</script></head>');
          res.writeHead(200, { 'content-type': MIME[ext]! }); res.end(html); return;
        }
        res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' });
        createReadStream(target).pipe(res); return;
      }
    }
    if (url === '/rooms') {
      // PUBLIC ROOM LIST: every room on this node (game, capacity, who has joined) — for the lobby UI.
      const list = [...rooms.values()].map((r) => ({
        name: r.name, game: r.game.id, title: r.game.title, seats: r.maxSeats,
        players: r.seats.map((sock, i) => (sock || r.rec.reserved[i] || r.bots[i] ? { seat: i, name: r.rec.names?.[i] ?? `P${i + 1}`, online: !!sock || !!r.bots[i], bot: r.bots[i] ?? null } : null)).filter(Boolean),
        full: tableFull(r),
        seq: r.seq, lastActive: r.lastActive,
      }));
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(list)); return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' }); res.end('games server\n');
  });
  const wss = new WebSocketServer({ server });

  wss.on('connection', (sock) => {
    let room: Room | undefined; let seat = 0; let spectating = false;
    const rlEnabled = process.env.RATE_LIMIT !== '0';
    const limiter = new RateLimiter(Number(process.env.RATE_BURST) || 20, Number(process.env.RATE_PER_SEC) || 10);
    (sock as unknown as { isAlive?: boolean }).isAlive = true;
    sock.on('pong', () => { (sock as unknown as { isAlive?: boolean }).isAlive = true; });

    async function handleMessage(buf: WebSocket.RawData) {
      let msg: Record<string, unknown>;
      const raw: Uint8Array = Buffer.isBuffer(buf) ? new Uint8Array(buf) : new Uint8Array(buf as ArrayBuffer);
      const kind = frameKind(raw);
      if (kind === FRAME_INTENT) { try { msg = { type: 'intent', msg: decodeIntent(raw) }; } catch { control(sock, { type: 'error', reason: 'bad intent frame' }); return; } }
      else if (kind === FRAME_CONTROL) { try { msg = decodeControl(raw); } catch { control(sock, { type: 'error', reason: 'bad control frame' }); return; } }
      else { control(sock, { type: 'error', reason: 'expected a binary frame' }); return; }

      if (msg.type === 'queue') { await enqueue(sock, String(msg.game || 'blackjack'), String(msg.name || 'P'), Number(msg.seats) || undefined); return; }
      if (msg.type === 'unqueue') { removeFromQueues(sock); control(sock, { type: 'queue', game: String(msg.game || ''), waiting: 0, need: 0, cancelled: true }); return; }
      if (msg.type === 'join' || msg.type === 'spectate') {
        const name = String(msg.room || 'default').slice(0, 32);
        let r = rooms.get(name);
        if (!r) {
          // not hosted here: try to take over from the shared store (another node may have hosted it)
          const rec = await store.load(name);
          if (rec) {
            const got = await store.claim(name, nodeId, leaseTtlMs);
            if (!got) { const o = await store.owner(name); control(sock, { type: 'error', reason: 'room hosted elsewhere', owner: o?.nodeId }); return; }
            r = rebuild(rec);
            if (!r) { control(sock, { type: 'error', reason: `unknown game ${rec.game}` }); return; }
            rooms.set(name, r);
          } else {
            const gameId = String(msg.game || 'blackjack');
            const mod = getGame(gameId);
            if (!mod) { control(sock, { type: 'error', reason: `unknown game ${gameId}` }); return; }
            const wantSeats = Math.max(mod.minSeats, Math.min(mod.maxSeats, Number(msg.seats) || mod.maxSeats));
            const seed = (Number(msg.seed) || 1) >>> 0;
            const got = await store.claim(name, nodeId, leaseTtlMs);
            if (!got) { const o = await store.owner(name); control(sock, { type: 'error', reason: 'room hosted elsewhere', owner: o?.nodeId }); return; }
            const rec: RoomRecord = { v: 1, name, game: gameId, seed, seats: wantSeats, seq: 0, log: [], tokens: new Array(wantSeats).fill(undefined), names: new Array(wantSeats).fill(null), reserved: new Array(wantSeats).fill(null), lastActive: Date.now(), createdAt: Date.now() };
            r = makeRoom(name, mod, mod.create(seed, wantSeats), rec, 0, Date.now());
            rooms.set(name, r);
            await store.save(recordOf(r));
          }
        } else {
          // hosted here: renew our lease (best effort)
          await store.claim(name, nodeId, leaseTtlMs);
        }
        r.lastActive = Date.now();
        if (msg.type === 'spectate') { spectating = true; room = r; r.spectators.add(sock); control(sock, { type: 'joined', room: name, spectator: true, game: r.game.id }); send(sock, viewFrame(r, null)); control(sock, { type: 'room', room: name, game: r.game.id, seats: r.maxSeats, members: membersOf(r) }); return; }
        // reconnect by token
        if (msg.token) {
          for (let i = 0; i < r.seats.length; i++) {
            if ((r.rec.reserved[i]?.token === msg.token || r.rec.tokens[i] === msg.token) && r.seats[i] === undefined) {
              seat = i; r.seats[i] = sock; r.rec.tokens[i] = String(msg.token); r.rec.reserved[i] = null;
              if (msg.name) { r.rec.names ??= []; r.rec.names[i] = String(msg.name).slice(0, 24); }
              room = r;
              control(sock, { type: 'joined', room: name, seat, game: r.game.id, players: r.seats.filter(Boolean).length, token: msg.token, seq: r.seq, reconnected: true, host: seat === r.host });
              scheduleBots(r);
              await store.save(recordOf(r));
              send(sock, viewFrame(r, seat));
              control(sock, { type: 'room', room: name, game: r.game.id, seats: r.maxSeats, members: membersOf(r) });
              broadcast(r);
              return;
            }
          }
        }
        // free seat (skip AI seats)
        let free = -1; for (let i = 0; i < r.seats.length; i++) if (r.seats[i] === undefined && r.rec.reserved[i] == null && !r.bots[i]) { free = i; break; }
        if (free < 0) { control(sock, { type: 'error', reason: 'room full' }); return; }
        seat = free; const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
        r.rec.tokens[seat] = token; r.seats[seat] = sock;
        r.rec.names ??= []; r.rec.names[seat] = msg.name ? String(msg.name).slice(0, 24) : `P${seat + 1}`;
        if (r.host < 0) r.host = seat; // the first human to join is the room host (may add/remove AI seats)
        room = r;
        control(sock, { type: 'joined', room: name, seat, game: r.game.id, players: r.seats.filter(Boolean).length, token, seq: r.seq, host: seat === r.host });
        scheduleBots(r);
        await store.save(recordOf(r));
        send(sock, viewFrame(r, seat));
        control(sock, { type: 'room', room: name, game: r.game.id, seats: r.maxSeats, members: membersOf(r) });
        broadcast(r);
        return;
      }
      if (!room) { control(sock, { type: 'error', reason: 'join first' }); return; }
      if (spectating) { control(sock, { type: 'error', reason: 'spectators cannot act' }); return; }
      if (msg.type === 'restart') {
        room.rec.log = []; room.rec.seed = (Date.now() >>> 0); room.rec.seq = 0; room.seq = 0; room.events = [];
        room.g = room.game.create(room.rec.seed, room.maxSeats); room.seq++; room.lastActive = Date.now();
        scheduleBots(room);
        await store.save(recordOf(room)); broadcast(room); return;
      }
      // ---- AI SEATS: the host may add an AI (bot) to an empty seat, or remove one ----
      if (msg.type === 'addBot' || msg.type === 'removeBot') {
        if (seat !== room.host) { control(sock, { type: 'error', reason: 'only the room host can manage AI seats' }); return; }
        if (room.rec.log.length > 0 || room.game.view(room.g, 0).over) { control(sock, { type: 'error', reason: 'game already started' }); return; }
        if (msg.type === 'addBot') {
          const bot = String(msg.bot || 'heuristic');
          if (!BOT_NAMES[bot]) { control(sock, { type: 'error', reason: `unknown bot ${bot}` }); return; }
          const wantSeat = msg.seat !== undefined ? Number(msg.seat) : -1;
          let idx = -1;
          if (Number.isInteger(wantSeat) && wantSeat >= 0 && wantSeat < room.maxSeats) { if (room.seats[wantSeat] === undefined && room.rec.reserved[wantSeat] == null && !room.bots[wantSeat]) idx = wantSeat; }
          else { for (let i = 0; i < room.maxSeats; i++) if (room.seats[i] === undefined && room.rec.reserved[i] == null && !room.bots[i]) { idx = i; break; } }
          if (idx < 0) { control(sock, { type: 'error', reason: 'no empty seat for AI' }); return; }
          room.bots[idx] = bot;
          room.rec.names ??= []; room.rec.names[idx] = BOT_NAMES[bot] ?? 'AI';
        } else {
          const wantSeat = msg.seat !== undefined ? Number(msg.seat) : -1;
          const idx = Number.isInteger(wantSeat) ? wantSeat : room.bots.findIndex((b) => !!b);
          if (idx < 0 || idx >= room.maxSeats || !room.bots[idx]) { control(sock, { type: 'error', reason: 'no AI at that seat' }); return; }
          room.bots[idx] = null;
          room.rec.names ??= []; room.rec.names[idx] = null;
        }
        scheduleBots(room); // if the table just became full, AI seats start acting
        await store.save(recordOf(room));
        broadcast(room);
        return;
      }
      if (msg.type === 'intent') {
        if (rlEnabled && !limiter.take()) {
          room.audit.record({ seq: room.seq, room: room.name, seat, game: room.game.id, msg: (msg.msg ?? {}) as Record<string, unknown>, ok: false, reason: 'rate limited' });
          control(sock, { type: 'error', reason: 'rate limited' });
          return;
        }
        const m = (msg.msg ?? {}) as Record<string, unknown>;
        const err = applyRoomIntent(room, seat, m);
        room.audit.record({ seq: room.seq, room: room.name, seat, game: room.game.id, msg: m, ok: !err, ...(err ? { reason: err } : {}) });
        if (err) control(sock, { type: 'error', reason: err });
        else {
          scheduleBots(room); // AI seats respond (paced, one move per tick)
          await store.save(recordOf(room)); // durable BEFORE clients see it (crash-safe + failover-safe)
          broadcast(room);
        }
        return;
      }
      if (msg.type === 'replay') {
        // REPLAY / RECORDING: return the replayable record (game, seed, seats, names, accepted intents).
        control(sock, { type: 'replay', ok: true, game: room.rec.game, seed: room.rec.seed, seats: room.rec.seats, names: room.rec.names ?? [], log: room.rec.log, seq: room.seq });
        return;
      }
      if (msg.type === 'audit') {
        const tok = process.env.AUDIT_TOKEN;
        if (tok && msg.token !== tok) { control(sock, { type: 'error', reason: 'forbidden' }); return; }
        control(sock, { type: 'audit', size: room.audit.size(), rejections: room.audit.rejections().length, rate: room.audit.rejectionRate() });
        return;
      }
      if (msg.type === 'verify') {
        // P4/P5 anti-cheat spot-check: replay the stored intent log on a FRESH game instance and compare.
        const mod = room.game; const fresh = mod.create(room.rec.seed >>> 0, room.rec.seats);
        for (const { seat: s, msg: mm } of room.rec.log) mod.intent(fresh, mm, s);
        const live = digestView(mod.view(room.g, 0)); const replayed = digestView(mod.view(fresh, 0));
        control(sock, { type: 'verify', ok: live === replayed, live, replayed, log: room.rec.log.length });
        return;
      }
      control(sock, { type: 'error', reason: 'unknown message' });
    }

    sock.on('message', (buf) => {
      void handleMessage(buf).catch((e) => control(sock, { type: 'error', reason: 'server error: ' + String(e) }));
    });

    sock.on('close', () => {
      removeFromQueues(sock);
      if (!room) return;
      if (spectating) { room.spectators.delete(sock); return; }
      room.seats[seat] = undefined;
      const tok = room.rec.tokens[seat] ?? Math.random().toString(36).slice(2);
      const res: Reservation = { token: tok, until: Date.now() + GRACE_MS };
      room.rec.reserved[seat] = res;
      room.rec.tokens[seat] = tok;
      room.lastActive = Date.now();
      void store.save(recordOf(room)).catch(() => { /* */ });
      // tell the rest of the room that someone left (online flag changed)
      for (let sd = 0; sd < room.seats.length; sd++) { const sock2 = room.seats[sd]; if (sock2) control(sock2, { type: 'room', room: room.name, game: room.game.id, seats: room.maxSeats, members: membersOf(room) }); }
      for (const w of room.spectators) control(w, { type: 'room', room: room.name, game: room.game.id, seats: room.maxSeats, members: membersOf(room) });
    });
  });

  // heartbeat: drop dead sockets
  const hb = setInterval(() => {
    for (const sock of wss.clients) { const c = sock as unknown as { isAlive?: boolean }; if (c.isAlive === false) { try { sock.terminate(); } catch { /* */ } continue; } c.isAlive = false; try { (sock as unknown as { ping(): void }).ping(); } catch { /* */ } }
  }, 30_000);
  hb.unref?.();

  // TTL reaper: drop idle in-memory rooms (releasing the lease); expire old records from the store.
  const ttl = setInterval(() => {
    void (async () => {
      const now = Date.now();
      for (const [name, r] of rooms) {
        const hasSockets = r.seats.some(Boolean) || r.spectators.size > 0;
        if (!hasSockets && now - r.lastActive > roomTtlMs) {
          if (r.botTimer) { clearTimeout(r.botTimer); r.botTimer = undefined; }
          rooms.delete(name);
          await store.release(name, nodeId).catch(() => { /* */ });
        }
      }
      for (const name of await store.list().catch(() => [] as string[])) {
        if (rooms.has(name)) continue;
        const rec = await store.load(name).catch(() => undefined);
        if (rec && now - rec.lastActive > roomExpireMs) await store.remove(name).catch(() => { /* */ });
      }
    })();
  }, Math.min(60_000, Math.max(200, Math.floor(roomTtlMs / 2))));
  ttl.unref?.();

  const ready = packsLoaded.then(() => new Promise<void>((resolve) => {
    server.listen(port, '0.0.0.0', () => { console.log('games server on :' + (server.address() as { port: number }).port); resolve(); });
  }));
  const close = () => { clearInterval(hb); clearInterval(ttl); wss.clients.forEach((c) => { try { c.terminate(); } catch { /* */ } }); server.close(); try { void store.close?.(); } catch { /* */ } };
  return { server, wss, rooms, store, nodeId, ready, close };
}

/** Route a room name to one node in a list (consistent hashing) — a simple stateless gateway helper. */
export function routeRoom(name: string, nodes: string[]): string {
  if (nodes.length === 0) throw new Error('no nodes');
  return nodes[Number.parseInt(hashString(name).slice(0, 6), 16) % nodes.length]!;
}

const isMain = typeof process !== 'undefined' && !!process.argv[1] && /(^|\/)games-server\.(js|cjs|ts)$/.test(process.argv[1]);
if (isMain) createGamesServer();
