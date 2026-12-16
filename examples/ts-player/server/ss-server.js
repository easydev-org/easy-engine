// Authoritative 三国杀 server (Node + TypeScript). Imports the SAME ruleset the client/tests use
// (`sanguosha.ts`), so there is no rule drift. One GameState per room; clients send intents, the server
// validates through the engine's own perform()/pass() and pushes per-seat snapshots (other hands hidden).
//
// Protocol (JSON over WebSocket):
//   client -> server: { type:'join', room, name?, token? }
//                     { type:'act', action:{ type, actor, target?, choice? } }
//                     { type:'pass' } | { type:'restart' }
//   server -> client: { type:'joined', room, seat, seats, token }
//                     { type:'state', ...view } | { type:'error', reason }
//
// Run: node dist/server/ss-server.js   (env PORT, default 8094).
import { WebSocketServer } from 'ws';
import http from 'node:http';
import { createSanguosha, sgEndTurn, viewOf, spectatorView, newSGReplay, } from '../cardengine/sanguosha.js';
import { perform, pass } from '../cardengine/effects.js';
import { snapshot, restore } from '../cardengine/persist.js';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
const NUM_SEATS = 4;
const SNAP_DIR = process.env.SG_SNAP_DIR || '/tmp/sanguosha-rooms';
function snapPath(room) { return path.join(SNAP_DIR, encodeURIComponent(room) + '.json'); }
const ARCHIVE_DIR = path.join(SNAP_DIR, 'archive');
function archivePath(room) { return path.join(ARCHIVE_DIR, encodeURIComponent(room) + '.json'); }
/** after this long with no live token/spectator/connection, a room is moved to archive/ then deleted. */
const ARCHIVE_TTL_MS = Number(process.env.SG_ARCHIVE_TTL_MS) || 24 * 60 * 60 * 1000;
/** after this long in the archive, the file is deleted entirely. */
const DELETE_TTL_MS = Number(process.env.SG_DELETE_TTL_MS) || 7 * 24 * 60 * 60 * 1000;
/** archive payloads larger than this are gzip-compressed (stored as .json.gz). */
const ARCHIVE_GZIP_BYTES = Number(process.env.SG_ARCHIVE_GZIP_BYTES) || 8 * 1024;
function archiveGzPath(room) { return archivePath(room) + '.gz'; }
/** write an archive payload, gzipping when large; returns the path written. */
function writeArchive(room, payload) {
    if (Buffer.byteLength(payload) > ARCHIVE_GZIP_BYTES) {
        fs.writeFileSync(archiveGzPath(room), zlib.gzipSync(Buffer.from(payload, 'utf8')));
        try {
            fs.unlinkSync(archivePath(room));
        }
        catch { /* ignore */ }
        return archiveGzPath(room);
    }
    fs.writeFileSync(archivePath(room), payload);
    try {
        fs.unlinkSync(archiveGzPath(room));
    }
    catch { /* ignore */ }
    return archivePath(room);
}
/** read an archive payload (plain .json or .json.gz). */
function readArchive(room) {
    try {
        if (fs.existsSync(archivePath(room)))
            return fs.readFileSync(archivePath(room), 'utf8');
    }
    catch { /* ignore */ }
    try {
        if (fs.existsSync(archiveGzPath(room)))
            return zlib.gunzipSync(fs.readFileSync(archiveGzPath(room))).toString('utf8');
    }
    catch { /* ignore */ }
    return undefined;
}
// ---------------------------------------------------------------------------------------------------
// Structured logging (one JSON line per event) + a short request id per inbound message.
// SG_LOG=off silences it; SG_LOG=pretty prints a compact human form instead of JSON.
// ---------------------------------------------------------------------------------------------------
const LOG_MODE = process.env.SG_LOG || 'json';
let reqCounter = 0;
function newReqId() { return (++reqCounter).toString(36) + '-' + Date.now().toString(36); }
function logEvent(level, event, fields = {}) {
    if (LOG_MODE === 'off')
        return;
    const rec = { t: new Date().toISOString(), level, event, ...fields };
    if (LOG_MODE === 'pretty') {
        const { t, level: lv, event: ev, ...rest } = rec;
        // eslint-disable-next-line no-console
        console.log(`${t} ${lv.toUpperCase()} ${ev} ${JSON.stringify(rest)}`);
    }
    else {
        // eslint-disable-next-line no-console
        console.log(JSON.stringify(rec));
    }
}
// ---------------------------------------------------------------------------------------------------
// Per-room resource limits (guards against pathological/abusive rooms).
// ---------------------------------------------------------------------------------------------------
const limits = {
    maxActions: Number(process.env.SG_MAX_ACTIONS) || 5000, // replay log cap per room
    maxRooms: Number(process.env.SG_MAX_ROOMS) || 2000, // total rooms cap
};
/** adjust resource limits at runtime (tests, ops tuning); omitted fields are unchanged. */
export function setLimits(next) {
    if (next.maxActions !== undefined)
        limits.maxActions = next.maxActions;
    if (next.maxRooms !== undefined)
        limits.maxRooms = next.maxRooms;
}
class LimitError extends Error {
}
export function createSGMatch(opts = {}) {
    let g = createSanguosha(opts);
    /** bumps on every accepted action; lets a reconnecting client know whether it is up to date */
    let seq = 0;
    /** the most recently accepted action (for the delta broadcast) */
    let lastAction;
    // a replay log from the start (seed + actions) so a finished/ongoing match can be exported & replayed
    const replay = newSGReplay(opts.seed ?? 1);
    const recordAction = (seat, a) => {
        if (replay.actions.length >= limits.maxActions)
            throw new LimitError('room action limit reached');
        replay.actions.push({ seat, action: a });
    };
    function apply(msg) {
        try {
            return applyInner(msg);
        }
        catch (e) {
            if (e instanceof LimitError)
                return e.message;
            throw e;
        }
    }
    function applyInner(msg) {
        if (msg.type === 'restart') {
            g = createSanguosha(opts);
            replay.actions.length = 0;
            seq = 0;
            return undefined;
        }
        if (g.over)
            return 'game over';
        if (msg.type === 'pass') {
            if (!g.prompt)
                return 'no window';
            const who = g.prompt.player;
            const r = pass(g, who);
            if (r.ok) {
                recordAction(who, { type: 'pass' });
                lastAction = { seat: who, action: { type: 'pass' } };
                seq++;
            }
            return r.ok ? undefined : r.reason;
        }
        if (msg.type === 'act' && msg.action) {
            const a = msg.action;
            // a performer's identity is decided by the server from the actor's owner (never the client)
            const actorEnt = g.entities.get(a.actor);
            if (!actorEnt)
                return 'no such actor';
            const action = { type: a.type, actor: a.actor, player: actorEnt.owner, ...(a.target ? { target: a.target } : {}), ...(a.choice !== undefined ? { choice: a.choice } : {}) };
            const res = perform(g, action);
            if (res.ok) {
                recordAction(actorEnt.owner, action);
                lastAction = { seat: actorEnt.owner, action };
                seq++;
            }
            return res.ok ? undefined : res.reason;
        }
        if (msg.type === 'end') {
            if (g.turn.active !== msg.seat)
                return 'not your turn';
            const who = g.turn.active;
            recordAction(who, { type: 'end' });
            lastAction = { seat: who, action: { type: 'end' } };
            sgEndTurn(g);
            seq++;
            return undefined;
        }
        return 'unknown action';
    }
    return {
        apply,
        snap(seat) { return { type: 'state', seq, ...(seat === null ? spectatorView(g) : viewOf(g, seat)) }; },
        /** the replay log (seed + actions) — lets a client rebuild locally, or a reconnecting client catch up */
        get log() { return replay; },
        /** actions after `since` (for incremental catch-up); clamps to a valid range */
        since(since) {
            const n = Math.max(0, Math.min(Number.isFinite(since) ? since : 0, replay.actions.length));
            return { type: 'log', kind: replay.kind, version: replay.version, seed: replay.seed, ...(replay.base ? { base: replay.base } : {}), since: n, seq, actions: replay.actions.slice(n) };
        },
        get seq() { return seq; },
        takeLastAction() { const a = lastAction; lastAction = undefined; return a; },
        /** serialize the match (game state + replay log) for disk persistence */
        toJSON() { return { state: snapshot(g), replay }; },
        /** replace the live game with a restored snapshot (used when loading a room from disk) */
        restoreTo(state) { g = restore(state); },
        replaceReplay(log) { replay.actions = log.actions.slice(); },
        get state() { return g; },
        get over() { return g.over; },
        get replayFile() { return replay; },
    };
}
/** Rebuild a match from a persisted {state, replay} pair (server restart / room reload). */
export function matchFromJSON(data) {
    const m = createSGMatch({ seed: data.replay.seed });
    m.restoreTo(data.state);
    m.replaceReplay(data.replay);
    return m;
}
const GRACE_MS = Number(process.env.REJOIN_GRACE_MS) || 30000;
/** how long a persisted seat token stays reclaimable (survives restart); default 60 min */
const TOKEN_TTL_MS = Number(process.env.SG_TOKEN_TTL_MS) || 60 * 60 * 1000;
/** server heartbeat: ping every HEARTBEAT_MS; a socket that missed a pong is terminated. */
const HEARTBEAT_MS = Number(process.env.SG_HEARTBEAT_MS) || 30000;
const rooms = new Map();
const occupants = (r) => r.seats.filter(Boolean).length;
function saveRoom(r) {
    try {
        fs.mkdirSync(SNAP_DIR, { recursive: true });
        const base = r.match.toJSON();
        fs.writeFileSync(snapPath(r.name), JSON.stringify({ ...base, tokens: r.tokens, tokenUntil: r.tokenUntil, reserved: r.reserved }));
    }
    catch { /* ignore */ }
}
function resendLagging(room) {
    const seq = room.match.seq;
    for (let s = 0; s < NUM_SEATS; s++) {
        const sock = room.seats[s];
        if (!sock)
            continue;
        const c = sock;
        if (!c.deltaClient || typeof c.lastAck !== 'number')
            continue;
        // a delta is "in flight" while it is exactly one behind; only resend when 2+ behind
        if (seq - c.lastAck >= 2) {
            try {
                sock.send(JSON.stringify(room.match.since(c.lastAck + 1)));
            }
            catch { /* ignore */ }
        }
    }
}
function broadcast(room, action) {
    // delta frame (small): the accepted action + the new seq. Delta-mode clients apply it locally.
    const delta = action ? JSON.stringify({ type: 'delta', seq: room.match.seq, seat: action.seat, action: action.action }) : undefined;
    for (let s = 0; s < NUM_SEATS; s++) {
        const sock = room.seats[s];
        if (!sock)
            continue;
        try {
            sock.send(JSON.stringify(room.match.snap(s)));
        }
        catch { /* ignore */ }
        if (delta) {
            try {
                sock.send(delta);
            }
            catch { /* ignore */ }
        }
    }
    const spec = JSON.stringify(room.match.snap(null));
    for (const w of room.spectators) {
        try {
            w.send(spec);
            if (delta)
                w.send(delta);
        }
        catch { /* ignore */ }
    }
    room.lastActive = Date.now();
    saveRoom(room);
}
export function startServer(port = Number(process.env.PORT) || 8094) {
    const startedAt = Date.now();
    let peakConns = 0;
    const counters = {
        connectionsTotal: 0, messagesTotal: 0, actionsAccepted: 0, actionsRejected: 0,
        joins: 0, spectatorsJoined: 0, resends: 0, badFrames: 0,
    };
    const server = http.createServer((req, res) => {
        const url = (req.url || '/').split('?')[0];
        if (url === '/health') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true, uptimeMs: Date.now() - startedAt, rooms: rooms.size, connections: wss.clients.size }));
            return;
        }
        if (url === '/metrics') {
            let seats = 0, spectators = 0, actions = 0;
            for (const r of rooms.values()) {
                seats += r.seats.filter(Boolean).length;
                spectators += r.spectators.size;
                actions += r.match.replayFile.actions.length;
            }
            const m = {
                ok: true, uptimeMs: Date.now() - startedAt, rooms: rooms.size,
                connections: wss.clients.size, peakConnections: peakConns,
                seatedPlayers: seats, spectators, totalActions: actions,
                ...counters,
            };
            const fmt = (new URL(req.url || '/', 'http://x')).searchParams.get('format');
            if (fmt === 'prometheus') {
                const line = (k, v, help, type = 'gauge') => `# HELP ${k} ${help}\n# TYPE ${k} ${type}\n${k} ${v}\n`;
                let out = '';
                out += line('sanguosha_uptime_seconds', Math.round(m.uptimeMs / 1000), 'Server uptime in seconds', 'counter');
                out += line('sanguosha_rooms', m.rooms, 'Number of rooms');
                out += line('sanguosha_connections', m.connections, 'Current websocket connections');
                out += line('sanguosha_peak_connections', m.peakConnections, 'Peak concurrent connections');
                out += line('sanguosha_seated_players', m.seatedPlayers, 'Seated players across rooms');
                out += line('sanguosha_spectators', m.spectators, 'Spectators across rooms');
                out += line('sanguosha_total_actions', m.totalActions, 'Recorded actions across rooms');
                out += line('sanguosha_connections_total', m.connectionsTotal, 'Total connections accepted', 'counter');
                out += line('sanguosha_messages_total', m.messagesTotal, 'Total inbound messages', 'counter');
                out += line('sanguosha_actions_accepted_total', m.actionsAccepted, 'Actions accepted', 'counter');
                out += line('sanguosha_actions_rejected_total', m.actionsRejected, 'Actions rejected', 'counter');
                out += line('sanguosha_resends_total', m.resends, 'Delta resends performed', 'counter');
                out += line('sanguosha_bad_frames_total', m.badFrames, 'Malformed frames', 'counter');
                res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' });
                res.end(out);
                return;
            }
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(m));
            return;
        }
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('sanguosha server\n');
    });
    const wss = new WebSocketServer({ server });
    const seatToken = new WeakMap();
    wss.on('connection', (sock) => {
        peakConns = Math.max(peakConns, wss.clients.size);
        counters.connectionsTotal++;
        let room;
        let seat = 0;
        let spectating = false;
        // heartbeat + delta ack state
        const conn = sock;
        conn.isAlive = true;
        conn.lastAck = -1;
        conn.deltaClient = false;
        conn.lastAckAt = 0;
        sock.on('pong', () => { conn.isAlive = true; });
        logEvent('info', 'conn.open', { connections: wss.clients.size });
        sock.on('message', (buf) => {
            const reqId = newReqId();
            conn.reqId = reqId;
            counters.messagesTotal++;
            let msg;
            let rawBytes = 0;
            try {
                rawBytes = Buffer.byteLength(buf.toString());
            }
            catch { /* ignore */ }
            try {
                msg = JSON.parse(buf.toString());
            }
            catch {
                counters.badFrames++;
                sock.send(JSON.stringify({ type: 'error', reason: 'bad json', reqId }));
                logEvent('warn', 'msg.badjson', { reqId, bytes: rawBytes });
                return;
            }
            if (msg.type === 'join' || msg.type === 'spectate') {
                const name = (msg.room || 'default').slice(0, 32);
                let r = rooms.get(name);
                if (!r && rooms.size >= limits.maxRooms) {
                    sock.send(JSON.stringify({ type: 'error', reqId, reason: 'server at capacity' }));
                    logEvent('warn', 'room.capacity', { reqId, rooms: rooms.size });
                    return;
                }
                if (!r) {
                    // try to restore the room from a disk snapshot (survives server restarts)
                    let match = createSGMatch();
                    let tokens = new Array(NUM_SEATS).fill(undefined);
                    let tokenUntil = new Array(NUM_SEATS).fill(0);
                    let reserved = new Array(NUM_SEATS).fill(undefined);
                    try {
                        const liveFile = fs.existsSync(snapPath(name)) ? fs.readFileSync(snapPath(name), 'utf8') : undefined;
                        const raw = liveFile ?? readArchive(name);
                        if (raw !== undefined) {
                            const data = JSON.parse(raw);
                            if (data.state && data.replay)
                                match = matchFromJSON({ state: data.state, replay: data.replay });
                            if (Array.isArray(data.tokens))
                                tokens = data.tokens.slice(0, NUM_SEATS);
                            if (Array.isArray(data.reserved))
                                reserved = data.reserved.slice(0, NUM_SEATS);
                            if (Array.isArray(data.tokenUntil))
                                tokenUntil = data.tokenUntil.slice(0, NUM_SEATS);
                        }
                    }
                    catch { /* corrupt snapshot -> fresh match */ }
                    r = { name, match, tokens, tokenUntil, seats: new Array(NUM_SEATS).fill(undefined), reserved, spectators: new Set(), lastActive: Date.now() };
                    rooms.set(name, r);
                }
                const now = Date.now();
                for (let i = 0; i < NUM_SEATS; i++) {
                    const rv = r.reserved[i];
                    if (rv && rv.until < now)
                        r.reserved[i] = undefined;
                }
                for (let i = 0; i < NUM_SEATS; i++) {
                    const tu = r.tokenUntil[i] ?? 0;
                    if (tu && tu < now) {
                        r.tokens[i] = undefined;
                        r.tokenUntil[i] = 0;
                    }
                }
                // SPECTATOR: join read-only, take no seat, receive masked views
                if (msg.type === 'spectate') {
                    spectating = true;
                    room = r;
                    r.spectators.add(sock);
                    counters.spectatorsJoined++;
                    sock.send(JSON.stringify({ type: 'joined', room: name, spectator: true, reqId }));
                    try {
                        sock.send(JSON.stringify(room.match.snap(null)));
                    }
                    catch { /* ignore */ }
                    saveRoom(r);
                    return;
                }
                // reconnect: reclaim a seat by token — either an active reservation (recent drop) OR the
                // persistent owner token (survives a server restart). The seat must be empty.
                if (msg.token) {
                    for (let i = 0; i < NUM_SEATS; i++) {
                        const ownsSeat = r.reserved[i]?.token === msg.token || r.tokens[i] === msg.token;
                        if (ownsSeat && r.seats[i] === undefined) {
                            seat = i;
                            r.seats[i] = sock;
                            const tok = msg.token;
                            seatToken.set(sock, tok);
                            r.tokens[seat] = tok;
                            r.tokenUntil[seat] = Date.now() + TOKEN_TTL_MS;
                            r.reserved[i] = undefined;
                            room = r;
                            counters.joins++;
                            sock.send(JSON.stringify({ type: 'joined', room: name, seat, seats: occupants(r), token: tok, reconnected: true, seq: r.match.seq, reqId }));
                            try {
                                sock.send(JSON.stringify(r.match.snap(seat)));
                            }
                            catch { /* ignore */ }
                            broadcast(r);
                            saveRoom(r);
                            return;
                        }
                    }
                }
                // take a free, unreserved seat
                let free;
                for (let i = 0; i < NUM_SEATS; i++)
                    if (r.seats[i] === undefined && r.reserved[i] === undefined) {
                        free = i;
                        break;
                    }
                if (free === undefined) {
                    sock.send(JSON.stringify({ type: 'error', reqId, reason: 'room full' }));
                    logEvent('warn', 'join.full', { reqId, room: name });
                    return;
                }
                seat = free;
                const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
                seatToken.set(sock, token);
                r.tokens[seat] = token;
                r.tokenUntil[seat] = Date.now() + TOKEN_TTL_MS;
                r.seats[seat] = sock;
                room = r;
                counters.joins++;
                sock.send(JSON.stringify({ type: 'joined', room: name, seat, seats: occupants(r), token, seq: r.match.seq, reqId }));
                try {
                    sock.send(JSON.stringify(r.match.snap(seat)));
                }
                catch { /* ignore */ }
                broadcast(r);
                saveRoom(r);
                return;
            }
            if (!room) {
                sock.send(JSON.stringify({ type: 'error', reqId, reason: 'join a room first' }));
                return;
            }
            // ACK: a delta client reports the highest seq it has applied (loss detection / future resend)
            if (msg.type === 'ack') {
                const seqv = msg.seq;
                const clientReq = msg.reqId;
                if (typeof seqv === 'number') {
                    conn.lastAck = seqv;
                    conn.deltaClient = true;
                    conn.lastAckAt = Date.now();
                    // end-to-end trace: correlate the client's action reqId with the applied seq on the server
                    logEvent('info', 'ack.trace', { reqId, clientReqId: clientReq, room: room.name, seat, seq: seqv });
                    // immediate resend if the client is 2+ behind (don't wait for the periodic sweep)
                    if (room.match.seq - seqv >= 2) {
                        try {
                            sock.send(JSON.stringify(room.match.since(seqv + 1)));
                        }
                        catch { /* ignore */ }
                        counters.resends++;
                        logEvent('info', 'ack.resend', { reqId: conn.reqId, room: room.name, seat, ack: seqv, seq: room.match.seq });
                    }
                }
                return;
            }
            // SYNC: send the authoritative replay log so a client can rebuild the whole game locally
            // (delta transport). Works for players and spectators; read-only.
            if (msg.type === 'sync') {
                const since = typeof msg.since === 'number' ? msg.since : 0;
                try {
                    sock.send(JSON.stringify(room.match.since(since)));
                }
                catch { /* ignore */ }
                return;
            }
            if (spectating) {
                sock.send(JSON.stringify({ type: 'error', reqId, reason: 'spectators cannot act' }));
                return;
            }
            const err = room.match.apply({ ...msg, seat });
            if (err) {
                counters.actionsRejected++;
                sock.send(JSON.stringify({ type: 'error', reason: err, reqId }));
            }
            else
                counters.actionsAccepted++;
            const la = err ? undefined : room.match.takeLastAction();
            if (err)
                logEvent('info', 'action.rejected', { reqId, room: room.name, seat, reason: err });
            broadcast(room, la);
        });
        sock.on('close', () => {
            logEvent('info', 'conn.close', { room: room?.name, seat: spectating ? 'spectator' : seat });
            if (!room)
                return;
            if (spectating) {
                room.spectators.delete(sock);
                return;
            }
            room.seats[seat] = undefined;
            room.reserved[seat] = { token: seatToken.get(sock) ?? Math.random().toString(36).slice(2), until: Date.now() + GRACE_MS };
            try {
                saveRoom(room);
            }
            catch { /* ignore */ }
            setTimeout(() => {
                const noLiveToken = room.tokens.every((t, i) => !t || !room.tokenUntil[i] || room.tokenUntil[i] < Date.now());
                if (occupants(room) === 0 && room.spectators.size === 0 && noLiveToken && room.reserved.every((rv) => !rv || rv.until < Date.now()))
                    rooms.delete(room.name);
            }, GRACE_MS + 50);
        });
    });
    // periodic snapshot: persist every room so a restart can restore them. A room with nobody connected
    // and expired reservations is deleted (no stale files).
    const saveAll = () => {
        try {
            fs.mkdirSync(SNAP_DIR, { recursive: true });
            fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
        }
        catch { /* ignore */ }
        const now = Date.now();
        for (const r of rooms.values()) {
            const idle = occupants(r) === 0 && r.spectators.size === 0;
            const noLiveToken = r.tokens.every((t, i) => !t || !r.tokenUntil[i] || r.tokenUntil[i] < now);
            const noReservation = r.reserved.every((rv) => !rv || rv.until < now);
            if (idle && noLiveToken && noReservation) {
                // tiered: recent-but-idle -> archive/ (still restorable); too old -> delete both files
                const age = now - r.lastActive;
                const payload = (() => { try {
                    return JSON.stringify({ ...r.match.toJSON(), tokens: r.tokens, tokenUntil: r.tokenUntil, reserved: r.reserved });
                }
                catch {
                    return undefined;
                } })();
                try {
                    fs.unlinkSync(snapPath(r.name));
                }
                catch { /* ignore */ }
                if (age <= DELETE_TTL_MS && payload) {
                    try {
                        writeArchive(r.name, payload);
                    }
                    catch { /* ignore */ }
                }
                else {
                    try {
                        fs.unlinkSync(archivePath(r.name));
                    }
                    catch { /* ignore */ }
                    try {
                        fs.unlinkSync(archiveGzPath(r.name));
                    }
                    catch { /* ignore */ }
                }
                rooms.delete(r.name);
                logEvent('info', 'room.archived', { room: r.name, ageMs: age, deleted: age > DELETE_TTL_MS });
                continue;
            }
            try {
                const base = r.match.toJSON();
                fs.writeFileSync(snapPath(r.name), JSON.stringify({ ...base, tokens: r.tokens, tokenUntil: r.tokenUntil, reserved: r.reserved }));
            }
            catch { /* ignore */ }
        }
        // prune expired archive files (no longer worth keeping at all)
        try {
            for (const f of fs.readdirSync(ARCHIVE_DIR)) {
                const p = path.join(ARCHIVE_DIR, f);
                try {
                    if (now - fs.statSync(p).mtimeMs > DELETE_TTL_MS)
                        fs.unlinkSync(p);
                }
                catch { /* ignore */ }
            }
        }
        catch { /* ignore */ }
    };
    const timer = setInterval(saveAll, Number(process.env.SG_SNAP_MS) || 5000);
    timer.unref?.();
    // heartbeat: ping every client; terminate those that missed a pong (dead TCP / half-open sockets)
    const resendTick = setInterval(() => { for (const r of rooms.values())
        resendLagging(r); }, Number(process.env.SG_RESEND_MS) || 2000);
    resendTick.unref?.();
    const hb = setInterval(() => {
        for (const sock of wss.clients) {
            const c = sock;
            if (c.isAlive === false) {
                try {
                    sock.terminate();
                }
                catch { /* ignore */ }
                continue;
            }
            c.isAlive = false;
            try {
                sock.ping();
            }
            catch { /* ignore */ }
        }
    }, HEARTBEAT_MS);
    hb.unref?.();
    server.listen(port, '0.0.0.0', () => console.log('sanguosha server on :' + port));
    return { server, wss, rooms, saveAll, resendLagging, logEvent };
}
const isMain = typeof process !== 'undefined' && !!process.argv[1] && /(^|\/)ss-server\.(js|cjs|ts)$/.test(process.argv[1]);
if (isMain)
    startServer();
//# sourceMappingURL=ss-server.js.map