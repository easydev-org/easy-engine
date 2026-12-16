import { area, inArea, entity } from '../state.js';
import { registerGame } from './module.js';
import { buildGame, shuffleIds, cardView } from './lib.js';
const DEFS = {};
const NAMES = { 1: '守卫', 2: '神父', 3: '男爵', 4: '侍女', 5: '王子', 6: '国王', 7: '女伯爵', 8: '公主' };
const COUNTS = { 1: 5, 2: 2, 3: 2, 4: 2, 5: 2, 6: 1, 7: 1, 8: 1 };
for (let n = 1; n <= 8; n++)
    DEFS[`c${n}`] = { key: `c${n}`, name: NAMES[n], kind: 'll' };
function newLL(g, seats) {
    const shoe = g.shared.shoe;
    for (let n = 1; n <= 8; n++)
        for (let c = 0; c < (COUNTS[n]); c++) {
            const id = g.counters.nextId++;
            g.entities.set(id, { id, def: `c${n}`, name: NAMES[n], owner: 0, area: 'deck', stats: {}, tags: new Set(), data: { kind: 'll', value: n }, damage: 0 });
            shoe.items.push(id);
        }
    shuffleIds(g, shoe.items);
    // remove 1 face-down (2p variant)
    const setAside = shoe.items.pop();
    g.vars.setAside = setAside;
    for (let i = 0; i < seats; i++)
        drawLL(g, i);
    g.flow.actor = 0;
    g.vars.tokens = 0; // simplified: single round, last-standing wins
    g.vars.immune = -1;
}
function drawLL(g, p) { const id = g.shared.shoe.items.pop(); if (id === undefined)
    return undefined; area(g, p, 'hand').items.push(id); entity(g, id).area = 'hand'; return id; }
function alive(g, p) { return inArea(g, p, 'hand').length > 0; }
function val(g, id) { return Number(entity(g, id).data.value); }
export const loveletter = {
    id: 'loveletter', title: '情书 Love Letter', minSeats: 2, maxSeats: 2,
    create(seed, seats) {
        const cards = {};
        for (const k of Object.keys(DEFS))
            cards[k] = DEFS[k];
        const g = buildGame({ seed, seats, cards: cards, areas: [{ id: 'deck' }, { id: 'hand' }, { id: 'discard' }], shared: ['shoe', 'pile'], heroStats: () => ({}) });
        g.vars.immune = -1;
        g.vars.extra = 0;
        newLL(g, seats);
        return g;
    },
    view(g, viewer) {
        const seats = g.players.map((p) => ({
            seat: p.id, name: p.name, alive: alive(g, p.id),
            status: [`剩 ${inArea(g, p.id, 'hand').length} 张`, g.vars.immune === p.id ? '🛡' : ''].filter(Boolean),
            handCount: inArea(g, p.id, 'hand').length,
            hand: viewer === p.id ? inArea(g, p.id, 'hand').map((e) => cardView(e)) : [],
        }));
        const isTurn = viewer !== null && g.flow.actor === viewer && !g.over;
        return {
            game: 'loveletter', title: '情书', you: viewer ?? -1, seats,
            table: g.shared.pile.items.slice(-3).map((id) => cardView(entity(g, id))),
            chips: [`牌堆 ${g.shared.shoe.items.length}`],
            turn: { actor: g.flow.actor ?? null, step: '出牌', round: 1 },
            prompt: isTurn ? { yours: true, text: '选一张牌打出', actions: [] } : null,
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
        const id = Number(msg.uid);
        const e = entity(g, id);
        if (!e || e.area !== 'hand' || e.owner !== seat)
            return 'not your card';
        const other = (seat === 0 ? 1 : 0);
        const guess = Number(msg.guess || 0);
        const v = val(g, id);
        // Countess rule: if holding Countess(7) with King(6)/Prince(5), must play Countess
        const handVals = inArea(g, seat, 'hand').map((x) => val(g, x.id));
        if (v !== 7 && handVals.includes(7) && (handVals.includes(6) || handVals.includes(5)))
            return 'must play Countess';
        // play card
        area(g, seat, 'hand').items = area(g, seat, 'hand').items.filter((x) => x !== id);
        g.shared.pile.items.push(id);
        e.area = 'discard';
        resolveCard(g, seat, other, v, guess);
        if (g.over)
            return undefined;
        // draw back up
        if (inArea(g, seat, 'hand').length === 0) {
            if (!drawLL(g, seat)) { /* deck out */
                const a = inArea(g, 0, 'hand'), b = inArea(g, 1, 'hand');
                g.over = { winner: a.length && b.length ? (val(g, a[0].id) >= val(g, b[0].id) ? 0 : 1) : (a.length ? 0 : 1) };
                return undefined;
            }
        }
        // advance (unless extra turn)
        if ((g.vars.extra ?? 0) > 0)
            g.vars.extra = (g.vars.extra ?? 0) - 1;
        else
            g.flow.actor = other === seat ? seat : other;
        g.vars.immune = -1;
        return undefined;
    },
};
function resolveCard(g, me, other, v, guess) {
    if (v === 1) { // Guard: guess other's card value -> eliminated if correct
        const oh = inArea(g, other, 'hand');
        if (guess && oh[0] && val(g, oh[0].id) === guess)
            eliminate(g, other);
    }
    else if (v === 3) { // Baron: compare hands, lower is eliminated
        const mh = inArea(g, me, 'hand'), oh = inArea(g, other, 'hand');
        if (mh[0] && oh[0]) {
            const mv = val(g, mh[0].id), ov = val(g, oh[0].id);
            if (mv < ov)
                eliminate(g, me);
            else if (ov < mv)
                eliminate(g, other);
        }
    }
    else if (v === 4) {
        g.vars.immune = me;
    } // Handmaid: protected (until next turn)
    else if (v === 5) { // Prince: target discards, draws; Princess discarded => lose
        const oh = inArea(g, other, 'hand');
        if (oh[0]) {
            const d = oh[0].id;
            area(g, other, 'hand').items = area(g, other, 'hand').items.filter((x) => x !== d);
            g.shared.pile.items.push(d);
            entity(g, d).area = 'discard';
            if (val(g, d) === 8) {
                eliminate(g, other);
                return;
            }
            drawLL(g, other);
        }
    }
    else if (v === 6) { // King: trade hands
        const mh = inArea(g, me, 'hand'), oh = inArea(g, other, 'hand');
        if (mh[0] && oh[0]) {
            const a = mh[0].id, b = oh[0].id;
            area(g, me, 'hand').items = [b];
            area(g, other, 'hand').items = [a];
            entity(g, a).owner = other;
            entity(g, b).owner = me;
        }
    }
    else if (v === 8) {
        eliminate(g, me);
    } // Princess: you lose
}
function eliminate(g, p) { for (const id of inArea(g, p, 'hand').map((e) => e.id)) {
    g.shared.pile.items.push(id);
    entity(g, id).area = 'discard';
} area(g, p, 'hand').items = []; const other = p === 0 ? 1 : 0; g.over = { winner: other }; }
registerGame(loveletter);
//# sourceMappingURL=loveletter.js.map