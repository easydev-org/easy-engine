import { area, inArea, entity } from '../state.js';
import { registerGame } from './module.js';
import { buildGame, shuffleIds, cardView } from './lib.js';
const NAMES = { 1: '守卫', 2: '神父', 3: '男爵', 4: '侍女', 5: '王子', 6: '国王', 7: '女伯爵', 8: '公主' };
const COUNTS = { 1: 5, 2: 2, 3: 2, 4: 2, 5: 2, 6: 1, 7: 1, 8: 1 };
const DEFS = {};
for (let n = 1; n <= 8; n++)
    DEFS[`c${n}`] = { key: `c${n}`, name: NAMES[n], kind: 'll' };
function newLL(g, _seats) {
    const shoe = g.shared.shoe;
    for (let n = 1; n <= 8; n++)
        for (let c = 0; c < COUNTS[n]; c++) {
            const id = g.counters.nextId++;
            g.entities.set(id, { id, def: `c${n}`, name: NAMES[n], owner: 0, area: 'deck', stats: {}, tags: new Set(), data: { kind: 'll', value: n }, damage: 0 });
            shoe.items.push(id);
        }
    shuffleIds(g, shoe.items);
    const seats = g.players.length;
    const burn = seats === 2 ? 1 : seats === 3 ? 1 : 1; // face-down set-aside (official: 1 for 2-4p here)
    for (let b = 0; b < burn; b++)
        g.vars[`setAside${b}`] = shoe.items.pop() ?? 0;
    for (let i = 0; i < seats; i++)
        drawLL(g, i); // one card each
    g.flow.actor = 0;
    drawLL(g, g.flow.actor); // seat 0 draws to 2 to start
    for (let i = 0; i < seats; i++) {
        g.vars[`prot${i}`] = 0;
        g.vars[`peek${i}`] = 0;
        g.vars[`elim${i}`] = 0;
    }
}
function drawLL(g, p) { const id = g.shared.shoe.items.pop(); if (id === undefined)
    return undefined; area(g, p, 'hand').items.push(id); entity(g, id).area = 'hand'; return id; }
function alive(g, p) { return (g.vars[`elim${p}`] ?? 0) === 0; }
function val(g, id) { return Number(entity(g, id).data.value); }
function discardCard(g, p, id) { area(g, p, 'hand').items = area(g, p, 'hand').items.filter((x) => x !== id); g.shared.pile.items.push(id); entity(g, id).area = 'discard'; }
function protectedOf(g, p) { return (g.vars[`prot${p}`] ?? 0) === 1; }
function eliminate(g, p) {
    g.vars[`elim${p}`] = 1;
    for (const id of inArea(g, p, 'hand').map((e) => e.id))
        discardCard(g, p, id);
    const aliveSeats = g.players.map((x) => x.id).filter((id) => alive(g, id));
    if (aliveSeats.length === 1)
        g.over = { winner: aliveSeats[0] };
    else if (aliveSeats.length === 0)
        g.over = { winner: 'draw' };
}
function nextAlive(g, from) {
    const n = g.players.length;
    for (let i = 1; i <= n; i++) {
        const s = (from + i) % n;
        if (alive(g, s))
            return s;
    }
    return from;
}
export const loveletter = {
    id: 'loveletter', title: '情书 Love Letter', minSeats: 2, maxSeats: 4,
    create(seed, seats = 2) {
        seats = Math.max(2, Math.min(4, seats));
        const cards = {};
        for (const k of Object.keys(DEFS))
            cards[k] = DEFS[k];
        const g = buildGame({ seed, seats, cards: cards, areas: [{ id: 'deck' }, { id: 'hand' }, { id: 'discard' }], shared: ['shoe', 'pile'], heroStats: () => ({}) });
        newLL(g, seats);
        return g;
    },
    view(g, viewer) {
        const seats = g.players.map((p) => {
            // Priest peek: owner sees opponent's current card value.
            const peekVal = viewer === p.id ? Number(g.vars[`peek${p.id}`] ?? 0) : 0;
            return {
                seat: p.id, name: p.name, alive: alive(g, p.id),
                status: [`剩 ${inArea(g, p.id, 'hand').length} 张`, protectedOf(g, p.id) ? '🛡侍女保护' : '', peekVal ? `已窥探: ${NAMES[peekVal]}` : ''].filter(Boolean),
                handCount: inArea(g, p.id, 'hand').length,
                hand: viewer === p.id ? inArea(g, p.id, 'hand').map((e) => cardView(e)) : [],
            };
        });
        const isTurn = viewer !== null && g.flow.actor === viewer && !g.over;
        const myHand = viewer !== null ? inArea(g, viewer, 'hand') : [];
        return {
            game: 'loveletter', title: '情书', you: viewer ?? -1, seats,
            table: g.shared.pile.items.slice(-3).map((id) => cardView(entity(g, id))),
            chips: [`牌堆 ${g.shared.shoe.items.length}`],
            turn: { actor: g.flow.actor ?? null, step: '出牌', round: 1 },
            prompt: isTurn ? { yours: true, text: `打出一张牌（守卫可猜 2-8${myHand.some((e) => [1, 2, 3, 5, 6].includes(Number(e.data.value))) ? '，需选目标' : ''}）`, actions: myHand.map((e) => ({ type: 'play', label: `出 ${e.name}` })) } : null,
            over: g.over ? { winner: g.over.winner, text: g.over.winner === 'draw' ? '平局' : `${g.players[g.over.winner]?.name} 胜` } : null,
        };
    },
    intent(g, msg, seat) {
        if (g.over)
            return 'game over';
        if (g.flow.actor !== seat)
            return 'not your turn';
        if (msg.type !== 'play')
            return 'unknown';
        // clear a peek from a previous turn before resolving a new card (peek lasts until your next play)
        g.vars[`peek${seat}`] = 0;
        const id = Number(msg.uid);
        const e = entity(g, id);
        // trust AREA membership (a King trade moves cards between hands; area is authoritative)
        if (!e || !inArea(g, seat, 'hand').some((x) => x.id === id))
            return 'not your card';
        // choose a target among other alive players (needed for Guard/Priest/Baron/Prince/King)
        const aliveOthers = g.players.map((x) => x.id).filter((id) => id !== seat && alive(g, id));
        let other = msg.target !== undefined ? Number(msg.target) : -1;
        if (other < 0)
            other = aliveOthers[0] ?? -1;
        if (other === seat || !alive(g, other))
            return 'bad target';
        const v = val(g, id);
        const handVals = inArea(g, seat, 'hand').map((x) => val(g, x.id));
        // Countess rule (official): if you hold Countess(7) with King(6) or Prince(5), you MUST play Countess.
        if (v !== 7 && handVals.includes(7) && (handVals.includes(6) || handVals.includes(5)))
            return 'must play Countess';
        discardCard(g, seat, id);
        // resolve effect
        const guess = Number(msg.guess || 0);
        const protectedOther = protectedOf(g, other);
        if (v === 1) { // Guard: guess 2-8 (cannot name Guard); protected target is safe
            if (guess === 1 || guess < 2 || guess > 8)
                return void restoreAndError(g, seat, id, 'guard must guess 2-8');
            if (!protectedOther) {
                const oh = inArea(g, other, 'hand');
                if (oh[0] && val(g, oh[0].id) === guess)
                    eliminate(g, other);
            }
        }
        else if (v === 2) { // Priest: peek opponent's hand (their current card value)
            const oh = inArea(g, other, 'hand');
            g.vars[`peek${seat}`] = oh[0] ? val(g, oh[0].id) : 0;
        }
        else if (v === 3) { // Baron: compare hands; lower is eliminated; protected target => nothing
            if (!protectedOther) {
                const mh = inArea(g, seat, 'hand'), oh = inArea(g, other, 'hand');
                if (mh[0] && oh[0]) {
                    const mv = val(g, mh[0].id), ov = val(g, oh[0].id);
                    if (mv < ov) {
                        eliminate(g, seat);
                    }
                    else if (ov < mv)
                        eliminate(g, other);
                }
            }
        }
        else if (v === 4) {
            g.vars[`prot${seat}`] = 1;
        } // Handmaid: immune until your next turn
        else if (v === 5) { // Prince: target discards + redraws; if Princess discarded => lose
            if (!protectedOther) {
                const oh = inArea(g, other, 'hand');
                const d = oh[0]?.id;
                if (d !== undefined) {
                    const isPrincess = val(g, d) === 8;
                    discardCard(g, other, d);
                    if (isPrincess) {
                        eliminate(g, other);
                    }
                    else
                        drawLL(g, other);
                }
            }
        }
        else if (v === 6) { // King: trade hands (protected target => nothing)
            if (!protectedOther) {
                const mh = inArea(g, seat, 'hand'), oh = inArea(g, other, 'hand');
                const a = mh[0]?.id, b = oh[0]?.id;
                if (a !== undefined && b !== undefined) {
                    area(g, seat, 'hand').items = [b];
                    area(g, other, 'hand').items = [a];
                    entity(g, a).owner = other;
                    entity(g, b).owner = seat;
                }
            }
        }
        else if (v === 8) {
            eliminate(g, seat);
        } // Princess: you lose
        if (g.over)
            return undefined;
        // if the deck is exhausted and a player cannot draw to 2 next turn, the round ends; handled at turn start
        if (g.shared.shoe.items.length === 0) {
            endRound(g);
            return undefined;
        }
        g.vars[`prot${seat}`] = 0;
        const nxt = nextAlive(g, seat);
        g.flow.actor = nxt;
        if (alive(g, nxt) && inArea(g, nxt, 'hand').length < 2 && g.shared.shoe.items.length > 0)
            drawLL(g, nxt); // draw to 2
        return undefined;
    },
};
function restoreAndError(g, seat, id, reason) {
    // undo the discard we already did before validating the Guard guess
    g.shared.pile.items = g.shared.pile.items.filter((x) => x !== id);
    area(g, seat, 'hand').items.push(id);
    entity(g, id).area = 'hand';
    entity(g, id).owner = seat;
    return reason;
}
function endRound(g) {
    let best = -1, bestId = 'draw';
    for (const p of g.players) {
        if (!alive(g, p.id))
            continue;
        const h = inArea(g, p.id, 'hand');
        const v = h[0] ? val(g, h[0].id) : 0;
        if (v > best) {
            best = v;
            bestId = p.id;
        }
        else if (v === best)
            bestId = 'draw';
    }
    g.over = { winner: bestId };
}
registerGame(loveletter);
//# sourceMappingURL=loveletter.js.map