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
import { createSanguosha, sgEndTurn, } from '../cardengine/sanguosha.js';
import { perform, pass } from '../cardengine/effects.js';
const NUM_SEATS = 4;
/** A serializable per-seat view of the game (the requesting seat sees its own hand; others show counts). */
function view(g, seat) {
    const players = g.players.map((p) => {
        const h = g.entities.get(p.hero);
        const hand = (p.areas.hand?.items ?? []).map((id) => g.entities.get(id));
        return {
            seat: p.id,
            name: h.name,
            identity: String(h.data.identity ?? ''),
            hp: Math.max(0, (h.stats.maxHp ?? 4) + (h.mods?.maxHp ?? 0) - (h.damage ?? 0)),
            maxHp: (h.stats.maxHp ?? 4) + (h.mods?.maxHp ?? 0),
            alive: h.area === 'hero',
            isLord: h.data.identity === 'lord',
            equip: (p.areas.equip?.items ?? []).map((id) => {
                const e = g.entities.get(id);
                return { uid: e.id, name: e.name, slot: String(e.data.slot ?? '') };
            }),
            handCount: hand.length,
            // your own hand is visible; others are just a count
            hand: p.id === seat ? hand.map((c) => ({ uid: c.id, name: c.name, kind: String(c.data.kind ?? ''), suit: String(c.data.suit ?? ''), rank: Number(c.data.rank ?? 0) })) : [],
        };
    });
    return {
        turn: { active: g.turn.active, number: g.turn.number, phase: g.turn.phase },
        seat,
        players,
        over: g.over ?? null,
        // the open response window, if it's yours
        prompt: g.prompt ? { yours: g.prompt.player === seat, player: g.prompt.player, reason: g.prompt.reason, allow: g.prompt.allow ?? null, onPassCount: g.prompt.onPass ? g.prompt.onPass.length : 0 } : null,
        dying: g.dying ? { entity: g.dying.entity, seat: g.entities.get(g.dying.entity)?.owner ?? -1 } : null,
        deckCount: g.players[seat]?.areas.deck?.items.length ?? 0,
    };
}
export function createSGMatch(opts = {}) {
    let g = createSanguosha(opts);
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
            const r = pass(g, g.prompt.player);
            return r.ok ? undefined : r.reason;
        }
        if (msg.type === 'act' && msg.action) {
            const a = msg.action;
            // a performer's identity is decided by the server from the actor's owner (never the client)
            const actorEnt = g.entities.get(a.actor);
            if (!actorEnt)
                return 'no such actor';
            const res = perform(g, { type: a.type, actor: a.actor, player: actorEnt.owner, ...(a.target ? { target: a.target } : {}), ...(a.choice !== undefined ? { choice: a.choice } : {}) });
            return res.ok ? undefined : res.reason;
        }
        if (msg.type === 'end') {
            if (g.turn.active !== msg.seat)
                return 'not your turn';
            sgEndTurn(g);
            return undefined;
        }
        return 'unknown action';
    }
    return {
        apply,
        snap(seat) { return { type: 'state', ...view(g, seat) }; },
        get state() { return g; },
        get over() { return g.over; },
    };
}
const GRACE_MS = Number(process.env.REJOIN_GRACE_MS) || 30000;
const rooms = new Map();
const occupants = (r) => r.seats.filter(Boolean).length;
function broadcast(room) {
    for (let s = 0; s < NUM_SEATS; s++) {
        const sock = room.seats[s];
        if (!sock)
            continue;
        try {
            sock.send(JSON.stringify(room.match.snap(s)));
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
        sock.on('message', (buf) => {
            let msg;
            try {
                msg = JSON.parse(buf.toString());
            }
            catch {
                sock.send(JSON.stringify({ type: 'error', reason: 'bad json' }));
                return;
            }
            if (msg.type === 'join') {
                const name = (msg.room || 'default').slice(0, 32);
                let r = rooms.get(name);
                if (!r) {
                    r = { name, match: createSGMatch(), seats: new Array(NUM_SEATS).fill(undefined), reserved: new Array(NUM_SEATS).fill(undefined) };
                    rooms.set(name, r);
                }
                const now = Date.now();
                for (let i = 0; i < NUM_SEATS; i++) {
                    const rv = r.reserved[i];
                    if (rv && rv.until < now)
                        r.reserved[i] = undefined;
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
                            sock.send(JSON.stringify({ type: 'joined', room: name, seat, seats: occupants(r), token: tok, reconnected: true }));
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
                sock.send(JSON.stringify({ type: 'joined', room: name, seat, seats: occupants(r), token }));
                broadcast(r);
                return;
            }
            if (!room) {
                sock.send(JSON.stringify({ type: 'error', reason: 'join a room first' }));
                return;
            }
            const err = room.match.apply({ ...msg, seat });
            if (err)
                sock.send(JSON.stringify({ type: 'error', reason: err }));
            broadcast(room);
        });
        sock.on('close', () => {
            if (!room)
                return;
            room.seats[seat] = undefined;
            room.reserved[seat] = { token: seatToken.get(sock) ?? Math.random().toString(36).slice(2), until: Date.now() + GRACE_MS };
            setTimeout(() => {
                if (occupants(room) === 0 && room.reserved.every((rv) => !rv || rv.until < Date.now()))
                    rooms.delete(room.name);
            }, GRACE_MS + 50);
        });
    });
    server.listen(port, '0.0.0.0', () => console.log('sanguosha server on :' + port));
    return { server, wss, rooms };
}
const isMain = typeof process !== 'undefined' && !!process.argv[1] && /(^|\/)ss-server\.(js|cjs|ts)$/.test(process.argv[1]);
if (isMain)
    startServer();
//# sourceMappingURL=ss-server.js.map