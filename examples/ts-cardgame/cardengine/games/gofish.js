import { area, inArea, entity } from '../state.js';
import { registerGame } from './module.js';
import { buildGame, shuffleIds, cardView } from './lib.js';
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const DEFS = {};
for (const r of RANKS)
    DEFS[`r${r}`] = { key: `r${r}`, name: r, kind: 'gf' };
function build(g, seats) {
    const shoe = g.shared.shoe;
    for (const r of RANKS)
        for (let c = 0; c < 4; c++) {
            const id = g.counters.nextId++;
            g.entities.set(id, { id, def: `r${r}`, name: r, owner: 0, area: 'deck', stats: {}, tags: new Set(), data: { kind: 'gf', rank: r }, damage: 0 });
            shoe.items.push(id);
        }
    shuffleIds(g, shoe.items);
    g.vars.books0 = 0;
    g.vars.books1 = 0;
    g.vars.books2 = 0;
    for (let i = 0; i < seats; i++)
        for (let k = 0; k < 5; k++)
            draw(g, i);
    g.flow.actor = 0;
}
function draw(g, p) { const id = g.shared.shoe.items.pop(); if (id === undefined)
    return; area(g, p, 'hand').items.push(id); entity(g, id).area = 'hand'; }
function ranksOf(g, p) { const m = {}; for (const e of inArea(g, p, 'hand')) {
    const r = String(e.data.rank);
    m[r] = (m[r] ?? 0) + 1;
} return m; }
function scoreBooks(g, p) { const m = ranksOf(g, p); let b = 0; for (const r of RANKS)
    if ((m[r] ?? 0) >= 4)
        b++; return b; }
function rankList(g, p) { return [...new Set(inArea(g, p, 'hand').map((e) => String(e.data.rank)))]; }
export const gofish = {
    id: 'gofish', title: '钓鱼 Go Fish', minSeats: 2, maxSeats: 4,
    create(seed, seats = 2) {
        const cards = {};
        for (const k of Object.keys(DEFS))
            cards[k] = DEFS[k];
        const g = buildGame({ seed, seats, cards: cards, areas: [{ id: 'deck' }, { id: 'hand' }], shared: ['shoe'], heroStats: () => ({}) });
        build(g, seats);
        return g;
    },
    view(g, viewer) {
        const seats = g.players.map((p) => ({
            seat: p.id, name: p.name, alive: true,
            status: [`书 ${scoreBooks(g, p.id)}`], handCount: inArea(g, p.id, 'hand').length,
            hand: viewer === p.id ? inArea(g, p.id, 'hand').map((e) => ({ ...cardView(e), note: String(e.data.rank) })) : [],
        }));
        const isTurn = viewer !== null && g.flow.actor === viewer && !g.over;
        const total = g.players.reduce((a, p) => a + scoreBooks(g, p.id), 0);
        return {
            game: 'gofish', title: '钓鱼', you: viewer ?? -1, seats, table: [],
            chips: [`牌堆 ${g.shared.shoe.items.length}`, `已凑 ${total} 本书`],
            turn: { actor: g.flow.actor ?? null, step: '问牌', round: 1 },
            prompt: isTurn ? { yours: true, text: '选择要问的牌与对象', actions: rankList(g, viewer).map((r) => ({ type: 'ask', label: `问 ${r}`, needsTarget: true })) } : null,
            over: g.over ? { winner: g.over.winner, text: g.over.winner === 'draw' ? '平局' : `${g.players[g.over.winner]?.name} 胜` } : null,
        };
    },
    intent(g, msg, seat) {
        if (g.over)
            return 'game over';
        if (g.flow.actor !== seat)
            return 'not your turn';
        if (msg.type !== 'ask')
            return 'unknown';
        const rank = String(msg.rank);
        const target = Number(msg.target);
        if (target === seat || !g.players[target])
            return 'bad target';
        const give = inArea(g, target, 'hand').filter((e) => String(e.data.rank) === rank);
        if (give.length > 0) {
            for (const e of give) {
                area(g, target, 'hand').items = area(g, target, 'hand').items.filter((x) => x !== e.id);
                area(g, seat, 'hand').items.push(e.id);
                e.owner = seat;
            }
            // keep turn (same player asks again)
        }
        else {
            draw(g, seat);
            g.flow.actor = (seat + 1) % g.players.length;
        }
        check(g);
        return undefined;
    },
};
function check(g) {
    if (g.shared.shoe.items.length === 0) {
        let best = -1, win = 'draw';
        for (const p of g.players) {
            const b = scoreBooks(g, p.id);
            if (b > best) {
                best = b;
                win = p.id;
            }
            else if (b === best)
                win = 'draw';
        }
        g.over = { winner: win };
    }
}
registerGame(gofish);
//# sourceMappingURL=gofish.js.map