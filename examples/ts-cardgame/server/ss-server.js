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
import path from 'node:path';
const NUM_SEATS = 4;
const SNAP_DIR = process.env.SG_SNAP_DIR || '/tmp/sanguosha-rooms';
function snapPath(room) { return path.join(SNAP_DIR, encodeURIComponent(room) + '.json'); }
export function createSGMatch(opts = {}) {
    let g = createSanguosha(opts);
    /** bumps on every accepted action; lets a reconnecting client know whether it is up to date */
    let seq = 0;
    /** the most recently accepted action (for the delta broadcast) */
    let lastAction;
    // a replay log from the start (seed + actions) so a finished/ongoing match can be exported & replayed
    const replay = newSGReplay(opts.seed ?? 1);
    const recordAction = (seat, a) => { replay.actions.push({ seat, action: a }); };
    function apply(msg) {
        if (msg.type === 'restart') {
            g = createSanguosha(opts);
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
const rooms = new Map();
const occupants = (r) => r.seats.filter(Boolean).length;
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
}
export function startServer(port = Number(process.env.PORT) || 8094) {
    const server = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('sanguosha server\n'); });
    const wss = new WebSocketServer({ server });
    const seatToken = new WeakMap();
    wss.on('connection', (sock) => {
        let room;
        let seat = 0;
        let spectating = false;
        sock.on('message', (buf) => {
            let msg;
            try {
                msg = JSON.parse(buf.toString());
            }
            catch {
                sock.send(JSON.stringify({ type: 'error', reason: 'bad json' }));
                return;
            }
            if (msg.type === 'join' || msg.type === 'spectate') {
                const name = (msg.room || 'default').slice(0, 32);
                let r = rooms.get(name);
                if (!r) {
                    // try to restore the room from a disk snapshot (survives server restarts)
                    let match = createSGMatch();
                    try {
                        const file = snapPath(name);
                        if (fs.existsSync(file))
                            match = matchFromJSON(JSON.parse(fs.readFileSync(file, 'utf8')));
                    }
                    catch { /* corrupt snapshot -> fresh match */ }
                    r = { name, match, seats: new Array(NUM_SEATS).fill(undefined), reserved: new Array(NUM_SEATS).fill(undefined), spectators: new Set() };
                    rooms.set(name, r);
                }
                const now = Date.now();
                for (let i = 0; i < NUM_SEATS; i++) {
                    const rv = r.reserved[i];
                    if (rv && rv.until < now)
                        r.reserved[i] = undefined;
                }
                // SPECTATOR: join read-only, take no seat, receive masked views
                if (msg.type === 'spectate') {
                    spectating = true;
                    room = r;
                    r.spectators.add(sock);
                    sock.send(JSON.stringify({ type: 'joined', room: name, spectator: true }));
                    try {
                        sock.send(JSON.stringify(room.match.snap(null)));
                    }
                    catch { /* ignore */ }
                    return;
                }
                // reconnect: reclaim a reserved seat by token
                if (msg.token) {
                    for (let i = 0; i < NUM_SEATS; i++) {
                        if (r.reserved[i]?.token === msg.token && r.seats[i] === undefined) {
                            seat = i;
                            r.seats[i] = sock;
                            const tok = r.reserved[i].token;
                            seatToken.set(sock, tok);
                            r.reserved[i] = undefined;
                            room = r;
                            sock.send(JSON.stringify({ type: 'joined', room: name, seat, seats: occupants(r), token: tok, reconnected: true, seq: r.match.seq }));
                            try {
                                sock.send(JSON.stringify(r.match.snap(seat)));
                            }
                            catch { /* ignore */ }
                            broadcast(r);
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
                    sock.send(JSON.stringify({ type: 'error', reason: 'room full' }));
                    return;
                }
                seat = free;
                const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
                seatToken.set(sock, token);
                r.seats[seat] = sock;
                room = r;
                sock.send(JSON.stringify({ type: 'joined', room: name, seat, seats: occupants(r), token, seq: r.match.seq }));
                try {
                    sock.send(JSON.stringify(r.match.snap(seat)));
                }
                catch { /* ignore */ }
                broadcast(r);
                return;
            }
            if (!room) {
                sock.send(JSON.stringify({ type: 'error', reason: 'join a room first' }));
                return;
            }
            // SYNC: send the authoritative replay log so a client can rebuild the whole game locally
            // (delta transport). Works for players and spectators; read-only.
            if (msg.type === 'sync') {
                try {
                    sock.send(JSON.stringify({ type: 'log', ...room.match.log }));
                }
                catch { /* ignore */ }
                return;
            }
            if (spectating) {
                sock.send(JSON.stringify({ type: 'error', reason: 'spectators cannot act' }));
                return;
            }
            const err = room.match.apply({ ...msg, seat });
            if (err)
                sock.send(JSON.stringify({ type: 'error', reason: err }));
            const la = err ? undefined : room.match.takeLastAction();
            broadcast(room, la);
        });
        sock.on('close', () => {
            if (!room)
                return;
            if (spectating) {
                room.spectators.delete(sock);
                return;
            }
            room.seats[seat] = undefined;
            room.reserved[seat] = { token: seatToken.get(sock) ?? Math.random().toString(36).slice(2), until: Date.now() + GRACE_MS };
            setTimeout(() => {
                if (occupants(room) === 0 && room.spectators.size === 0 && room.reserved.every((rv) => !rv || rv.until < Date.now()))
                    rooms.delete(room.name);
            }, GRACE_MS + 50);
        });
    });
    // periodic snapshot: persist every room so a restart can restore them. A room with nobody connected
    // and expired reservations is deleted (no stale files).
    const saveAll = () => {
        try {
            fs.mkdirSync(SNAP_DIR, { recursive: true });
        }
        catch { /* ignore */ }
        for (const r of rooms.values()) {
            if (occupants(r) === 0 && r.spectators.size === 0 && r.reserved.every((rv) => !rv || rv.until < Date.now())) {
                try {
                    fs.unlinkSync(snapPath(r.name));
                }
                catch { /* ignore */ }
                rooms.delete(r.name);
                continue;
            }
            try {
                fs.writeFileSync(snapPath(r.name), JSON.stringify(r.match.toJSON()));
            }
            catch { /* ignore */ }
        }
    };
    const timer = setInterval(saveAll, Number(process.env.SG_SNAP_MS) || 5000);
    timer.unref?.();
    server.listen(port, '0.0.0.0', () => console.log('sanguosha server on :' + port));
    return { server, wss, rooms, saveAll };
}
const isMain = typeof process !== 'undefined' && !!process.argv[1] && /(^|\/)ss-server\.(js|cjs|ts)$/.test(process.argv[1]);
if (isMain)
    startServer();
//# sourceMappingURL=ss-server.js.map