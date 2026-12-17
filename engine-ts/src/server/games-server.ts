// Generic multiplayer server for ALL demo games. One server hosts any GameModule (from games/module.ts),
// so every game gets rooms + reconnect + per-seat view + spectator for free — no per-game server code.
//
// Protocol (JSON over WebSocket):
//   client -> { type:'join'|'spectate', room, game?, seats?, token? }
//             { type:'intent', msg:{ type, ... } }   (applied via the game module's intent())
//             { type:'restart' }
//   server -> { type:'joined', room, seat, game, players, token, seq }
//             { type:'state', ...GameView, seq } | { type:'error', reason, reqId }
//
// Run: node dist/server/games-server.js   env: PORT (default 8096), GAMES_SNAP_DIR.
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import http from 'node:http';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getGame, listGames, type GameModule } from '../cardengine/games/module.js';
import { snapshot, restore, type SerializedGame } from '../cardengine/persist.js';
import { registerWasmPacks } from '../cardengine/games/wasm-registry.js';
import type { GameState, PlayerId } from '../cardengine/core.js';
import { encodeView, encodeControl, decodeIntent, decodeControl, frameKind, FRAME_INTENT, FRAME_CONTROL } from '../net-codec.js';
import { RateLimiter, AuditLog } from '../hardening.js';

const GRACE_MS = Number(process.env.REJOIN_GRACE_MS) || 30000;

interface Room {
  name: string; game: GameModule; g: GameState;
  seats: (WebSocket | undefined)[];
  tokens: (string | undefined)[];
  tokenUntil: number[];
  reserved: { token: string; until: number }[];
  spectators: Set<WebSocket>;
  seq: number;
  lastActive: number;
  maxSeats: number;
  audit: AuditLog;
}
const rooms = new Map<string, Room>();

function send(sock: WebSocket, data: Uint8Array) { try { sock.send(data as never); } catch { /* */ } }
function viewFrame(r: Room, seat: PlayerId | null): Uint8Array { return encodeView({ type: 'state', seq: r.seq, ...r.game.view(r.g, seat) }); }
function control(sock: WebSocket, o: Record<string, unknown>) { send(sock, encodeControl(o)); }
function broadcast(r: Room) {
  for (let s = 0; s < r.seats.length; s++) { const sock = r.seats[s]; if (sock) send(sock, viewFrame(r, s)); }
  for (const w of r.spectators) send(w, viewFrame(r, null));
}

function defaultPackDir(): string {
  // The shipped product is .wasm packs only. Prefer the repo's assembled packs dir so `node dist/server/games-server.js`
  // works out of the box; fall back to ./wasm-packs (a deployed packs dir).
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const rel of ['../../wasm-poc/wasm-packs', '../../../wasm-poc/wasm-packs']) {
    const p = path.resolve(here, rel);
    if (existsSync(p)) return p;
  }
  return 'wasm-packs';
}

export function createGamesServer(port = Number(process.env.PORT) || 8096) {
  // The product is .wasm packs only. Register them BEFORE accepting connections so a client can never join
  // before its game exists (no async race). `ready` resolves once packs are loaded and the server is up.
  const packDir = process.env.GAMES_PACK_DIR || defaultPackDir();
  const packsLoaded = registerWasmPacks(packDir).then((ids) => { if (ids.length) console.log('loaded wasm packs: ' + ids.join(',')); }).catch(() => { /* none */ });
  const server = http.createServer((req, res) => {
    const url = (req.url || '/').split('?')[0];
    if (url === '/games') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(listGames())); return; }
    res.writeHead(200, { 'content-type': 'text/plain' }); res.end('games server\n');
  });
  const wss = new WebSocketServer({ server });

  wss.on('connection', (sock) => {
    let room: Room | undefined; let seat = 0; let spectating = false;
    // P4: per-connection intent rate limit (token bucket). Configurable; tests can disable with RATE_LIMIT=0.
    const rlEnabled = process.env.RATE_LIMIT !== '0';
    const limiter = new RateLimiter(Number(process.env.RATE_BURST) || 20, Number(process.env.RATE_PER_SEC) || 10);
    (sock as unknown as { isAlive?: boolean }).isAlive = true;
    sock.on('pong', () => { (sock as unknown as { isAlive?: boolean }).isAlive = true; });

    sock.on('message', (buf) => {
      let msg: Record<string, unknown>;
      const raw: Uint8Array = Buffer.isBuffer(buf) ? new Uint8Array(buf) : new Uint8Array(buf as ArrayBuffer);
      const kind = frameKind(raw);
      if (kind === FRAME_INTENT) { try { msg = { type: 'intent', msg: decodeIntent(raw) }; } catch { control(sock, { type: 'error', reason: 'bad intent frame' }); return; } }
      else if (kind === FRAME_CONTROL) { try { msg = decodeControl(raw); } catch { control(sock, { type: 'error', reason: 'bad control frame' }); return; } }
      else { control(sock, { type: 'error', reason: 'expected a binary frame' }); return; }

      if (msg.type === 'join' || msg.type === 'spectate') {
        const name = String(msg.room || 'default').slice(0, 32);
        let r = rooms.get(name);
        if (!r) {
          const gameId = String(msg.game || 'blackjack');
          const mod = getGame(gameId);
          if (!mod) { control(sock, { type: 'error', reason: `unknown game ${gameId}` }); return; }
          const wantSeats = Math.max(mod.minSeats, Math.min(mod.maxSeats, Number(msg.seats) || mod.maxSeats));
          r = { name, game: mod, g: mod.create((Number(msg.seed) || 1) >>> 0, wantSeats), seats: new Array(wantSeats).fill(undefined), tokens: new Array(wantSeats).fill(undefined), tokenUntil: new Array(wantSeats).fill(0), reserved: new Array(wantSeats).fill(undefined), spectators: new Set(), seq: 0, lastActive: Date.now(), maxSeats: wantSeats, audit: new AuditLog(Number(process.env.AUDIT_CAP) || 10000) };
          rooms.set(name, r);
        }
        if (msg.type === 'spectate') { spectating = true; room = r; r.spectators.add(sock); control(sock, { type: 'joined', room: name, spectator: true, game: r.game.id }); send(sock, viewFrame(r, null)); return; }
        // reconnect by token
        if (msg.token) { for (let i = 0; i < r.seats.length; i++) { if ((r.reserved[i]?.token === msg.token || r.tokens[i] === msg.token) && r.seats[i] === undefined) { seat = i; r.seats[i] = sock; r.tokens[i] = String(msg.token); r.tokenUntil[i] = Date.now() + 3600_000; r.reserved[i] = undefined as never; room = r; control(sock, { type: 'joined', room: name, seat, game: r.game.id, players: r.seats.filter(Boolean).length, token: msg.token, seq: r.seq, reconnected: true }); send(sock, viewFrame(r, seat)); broadcast(r); return; } } }
        // free seat
        let free = -1; for (let i = 0; i < r.seats.length; i++) if (r.seats[i] === undefined && r.reserved[i] === undefined) { free = i; break; }
        if (free < 0) { control(sock, { type: 'error', reason: 'room full' }); return; }
        seat = free; const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
        r.tokens[seat] = token; r.tokenUntil[seat] = Date.now() + 3600_000; r.seats[seat] = sock; room = r;
        control(sock, { type: 'joined', room: name, seat, game: r.game.id, players: r.seats.filter(Boolean).length, token, seq: r.seq });
        send(sock, viewFrame(r, seat));
        broadcast(r); return;
      }
      if (!room) { control(sock, { type: 'error', reason: 'join first' }); return; }
      if (spectating) { control(sock, { type: 'error', reason: 'spectators cannot act' }); return; }
      if (msg.type === 'restart') { room.g = room.game.create((Date.now() >>> 0), room.maxSeats); room.seq++; broadcast(room); return; }
      if (msg.type === 'intent') {
        if (rlEnabled && !limiter.take()) {
          room.audit.record({ seq: room.seq, room: room.name, seat, game: room.game.id, msg: (msg.msg ?? {}) as Record<string, unknown>, ok: false, reason: 'rate limited' });
          control(sock, { type: 'error', reason: 'rate limited' });
          return;
        }
        const err = room.game.intent(room.g, (msg.msg ?? {}) as Record<string, unknown>, seat);
        room.audit.record({ seq: room.seq, room: room.name, seat, game: room.game.id, msg: (msg.msg ?? {}) as Record<string, unknown>, ok: !err, ...(err ? { reason: err } : {}) });
        if (err) control(sock, { type: 'error', reason: err });
        else { room.seq++; room.lastActive = Date.now(); broadcast(room); }
        return;
      }
      if (msg.type === 'audit') {
        // ops endpoint: return the room's audit summary (rejection counts etc.) — guarded by AUDIT_TOKEN if set
        const tok = process.env.AUDIT_TOKEN;
        if (tok && msg.token !== tok) { control(sock, { type: 'error', reason: 'forbidden' }); return; }
        if (!room) { control(sock, { type: 'error', reason: 'join first' }); return; }
        control(sock, { type: 'audit', size: room.audit.size(), rejections: room.audit.rejections().length, rate: room.audit.rejectionRate() });
        return;
      }
      control(sock, { type: 'error', reason: 'unknown message' });
    });

    sock.on('close', () => {
      if (!room) return;
      if (spectating) { room.spectators.delete(sock); return; }
      room.seats[seat] = undefined;
      room.reserved[seat] = { token: room.tokens[seat] ?? Math.random().toString(36).slice(2), until: Date.now() + GRACE_MS };
    });
  });

  const hb = setInterval(() => { for (const sock of wss.clients) { const c = sock as unknown as { isAlive?: boolean }; if (c.isAlive === false) { try { sock.terminate(); } catch { /* */ } continue; } c.isAlive = false; try { (sock as unknown as { ping(): void }).ping(); } catch { /* */ } } }, 30000);
  hb.unref?.();

  const ready = packsLoaded.then(() => new Promise<void>((resolve) => {
    server.listen(port, '0.0.0.0', () => { console.log('games server on :' + port); resolve(); });
  }));
  return { server, wss, rooms, ready };
}

const isMain = typeof process !== 'undefined' && !!process.argv[1] && /(^|\/)games-server\.(js|cjs|ts)$/.test(process.argv[1]);
if (isMain) createGamesServer();
