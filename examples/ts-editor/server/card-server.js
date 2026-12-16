// Authoritative card-battle server (Node + TypeScript). Imports the SAME unit-tested rules the client
// uses (`cardrules.ts`, compiled to dist) — no rule duplication, no client/server drift.
//
// Rooms: clients JOIN a named room with two seats. One occupant = solo vs AI; two = 2-player PvP (turns
// alternate, no AI). Each client sees its own side as `player`; the opponent's hand is only a count.
//
// Protocol (JSON over WebSocket):
//   client -> server: { type:'join', room, name? } | { type:'play', uid } | { type:'attack', attacker, target }
//                     { type:'end' } | { type:'restart' }
//   server -> client: { type:'joined', room, seat, players, pvp } | { type:'state', ... } | { type:'error', reason }
//
// Run: node dist/server/card-server.js   (after `npm run build`). Env: PORT (default 8093).
import { WebSocketServer } from 'ws';
import http from 'node:http';
import { newGame, playMinion, castDamage, castHeal, attack, enemyTurn, winner, } from '../cardrules.js';
function view(side, hideHand) {
    return {
        hp: side.hp, mana: side.mana, maxmana: side.maxmana,
        handCount: side.hand.length,
        hand: hideHand ? [] : side.hand.map((c) => ({ uid: c.uid, name: c.name, cost: c.cost, kind: c.kind, atk: c.atk, hp: c.hp, dmg: c.dmg, heal: c.heal, color: c.color })),
        board: side.board.map((m) => ({ uid: m.uid, name: m.name, atk: m.atk, hp: m.hp, color: m.color, exhausted: m.exhausted })),
        deck: side.deck.length,
    };
}
/**
 * One authoritative match. All mutations go through cardrules; clients send intents. `apply` takes the
 * acting seat (0 = player side, 1 = enemy side) so the same match serves solo-vs-AI and 2-player PvP.
 */
export function createMatch() {
    let game = newGame();
    let over = undefined;
    let turn = 0; // whose turn to act
    let solo = true; // solo => after seat 0 ends, the AI resolves seat 1 immediately
    const checkOver = () => { const w = winner(game.player, game.enemy); if (w)
        over = w; };
    const sideOf = (s) => (s === 0 ? game.player : game.enemy);
    const foeOf = (s) => (s === 0 ? game.enemy : game.player);
    function apply(msg) {
        const seat = msg.seat ?? 0;
        if (over) {
            if (msg.type === 'restart') {
                game = newGame();
                over = undefined;
                turn = 0;
                return undefined;
            }
            return 'game over';
        }
        if (seat !== turn)
            return 'not your turn';
        const me = sideOf(seat), foe = foeOf(seat);
        if (msg.type === 'play') {
            const card = me.hand.find((c) => c.uid === msg.uid);
            if (!card)
                return 'no such card';
            if (card.cost > me.mana)
                return 'not enough mana';
            if (card.kind === 'minion') {
                if (!playMinion(me, card.uid, 0))
                    return 'cannot play';
            }
            else if (card.heal !== undefined) {
                if (!castHeal(me, card.uid))
                    return 'cannot heal';
            }
            else {
                const target = foe.board.length > 0 ? { type: 'minion', minion: foe.board[0] } : { type: 'hero' };
                if (!castDamage(me, foe, card.uid, target))
                    return 'cannot cast';
            }
            checkOver();
            return undefined;
        }
        if (msg.type === 'attack') {
            const atk = me.board.find((m) => m.uid === msg.attacker);
            if (!atk)
                return 'no such minion';
            if (atk.exhausted)
                return 'minion exhausted';
            const target = msg.target === 'hero' || foe.board.length === 0
                ? { type: 'hero' }
                : (() => { const m = foe.board.find((x) => x.uid === msg.target) ?? foe.board[0]; return { type: 'minion', minion: m }; })();
            if (!attack(me, foe, atk, target))
                return 'cannot attack';
            checkOver();
            return undefined;
        }
        if (msg.type === 'end') {
            for (const m of me.board)
                m.exhausted = false;
            me.maxmana = Math.min(10, me.maxmana + 1);
            me.mana = me.maxmana;
            if (me.deck.length && me.hand.length < 7)
                me.hand.push(me.deck.pop());
            if (solo && seat === 0) {
                // AI resolves the enemy turn immediately, then it's the player's turn again
                enemyTurn(game.enemy, game.player, 0);
                turn = 0;
            }
            else {
                turn = (seat === 0 ? 1 : 0);
            }
            checkOver();
            return undefined;
        }
        return 'unknown move';
    }
    function snap(seat = 0) {
        const me = sideOf(seat), foe = foeOf(seat);
        const overForMe = over === undefined ? undefined : ((over === 'win') === (seat === 0) ? 'win' : 'lose');
        return { type: 'state', turn: turn === seat ? 'player' : 'enemy', over: overForMe, player: view(me, false), enemy: view(foe, true) };
    }
    return { apply, snap, setSolo(s) { solo = s; }, get over() { return over; }, get turnSeat() { return turn; } };
}
const GRACE_MS = Number(process.env.REJOIN_GRACE_MS) || 30000;
const rooms = new Map();
function occupants(room) { return room.seats.filter(Boolean).length; }
function broadcast(room) {
    for (let s = 0; s < 2; s = (s + 1)) {
        const sock = room.seats[s];
        if (!sock)
            continue;
        try {
            sock.send(JSON.stringify(room.match.snap(s)));
        }
        catch { /* ignore */ }
    }
}
export function startServer(port = Number(process.env.PORT) || 8093) {
    const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('card server\n'); });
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
                    r = { name, match: createMatch(), seats: [undefined, undefined], pvp: false, reserved: [undefined, undefined] };
                    rooms.set(name, r);
                }
                const now = Date.now();
                // drop expired reservations
                for (let i = 0; i < 2; i++) {
                    const rv = r.reserved[i];
                    if (rv && rv.until < now)
                        r.reserved[i] = undefined;
                }
                // 1) reclaim a reserved seat with the matching token (reconnect)
                let reclaim;
                if (msg.token) {
                    for (let i = 0; i < 2; i = (i + 1)) {
                        if (r.reserved[i]?.token === msg.token && r.seats[i] === undefined) {
                            reclaim = i;
                            break;
                        }
                    }
                }
                if (reclaim !== undefined) {
                    seat = reclaim;
                    r.seats[seat] = sock;
                    const tok = r.reserved[seat].token;
                    seatToken.set(sock, tok);
                    r.reserved[seat] = undefined;
                    r.pvp = occupants(r) === 2;
                    r.match.setSolo(!r.pvp);
                    room = r;
                    sock.send(JSON.stringify({ type: 'joined', room: name, seat, players: occupants(r), pvp: r.pvp, token: tok, reconnected: true }));
                    broadcast(r);
                    return;
                }
                // 2) take a free, UNRESERVED seat (a reserved seat is held for its reconnecter during grace)
                const free = (i) => r.seats[i] === undefined && r.reserved[i] === undefined;
                if (free(0))
                    seat = 0;
                else if (free(1))
                    seat = 1;
                else {
                    sock.send(JSON.stringify({ type: 'error', reason: 'room full' }));
                    return;
                }
                const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
                seatToken.set(sock, token);
                r.seats[seat] = sock;
                r.pvp = occupants(r) === 2;
                r.match.setSolo(!r.pvp);
                room = r;
                sock.send(JSON.stringify({ type: 'joined', room: name, seat, players: occupants(r), pvp: r.pvp, token }));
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
            // keep the seat reserved for GRACE_MS so the same client can reconnect and resume
            room.reserved[seat] = { token: seatToken.get(sock) ?? Math.random().toString(36).slice(2), until: Date.now() + GRACE_MS };
            room.pvp = occupants(room) === 2;
            room.match.setSolo(!room.pvp);
            // if nobody is connected AND no live reservation remains after the grace, the room can be GC'd
            setTimeout(() => {
                if (occupants(room) === 0 && room.reserved.every((rv) => !rv || rv.until < Date.now()))
                    rooms.delete(room.name);
            }, GRACE_MS + 50);
        });
    });
    server.listen(port, '0.0.0.0', () => console.log('card server on :' + port));
    return { server, wss, rooms };
}
const isMain = typeof process !== 'undefined' && !!process.argv[1] && /(^|\/)card-server\.(js|cjs|ts)$/.test(process.argv[1]);
if (isMain)
    startServer();
//# sourceMappingURL=card-server.js.map