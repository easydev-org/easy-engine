import { area, inArea, entity } from '../state.js';
import { registerGame } from './module.js';
import { buildGame, shuffleIds, cardView } from './lib.js';
const RANKVAL = { '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14, '2': 15, '小王': 16, '大王': 17 };
const RANKS = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2', '小王', '大王'];
const DEFS = {};
for (const r of RANKS)
    DEFS[`r${r}`] = { key: `r${r}`, name: r, kind: 'ddz' };
function build(g) {
    const shoe = g.shared.shoe;
    const copies = {};
    for (const r of RANKS)
        copies[r] = 4;
    copies['小王'] = 1;
    copies['大王'] = 1;
    for (const r of RANKS)
        for (let c = 0; c < copies[r]; c++) {
            const id = g.counters.nextId++;
            g.entities.set(id, { id, def: `r${r}`, name: r, owner: 0, area: 'deck', stats: {}, tags: new Set(), data: { kind: 'ddz', rank: r, v: RANKVAL[r] }, damage: 0 });
            shoe.items.push(id);
        }
    shuffleIds(g, shoe.items);
    for (let i = 0; i < 3; i++)
        for (let k = 0; k < 17; k++)
            draw(g, i);
    // keep the 3 bottom cards in shared.bottom (revealed); awarded to the bid winner
    for (let k = 0; k < 3; k++) {
        const id = shoe.items.pop();
        g.shared.bottom.items.push(id);
        entity(g, id).area = 'bottom';
    }
    // BIDDING phase: each seat in turn bids 0-3; highest bid becomes landlord (0 passes). A bid of 3 ends
    // bidding immediately. Everyone passes -> redeal handled by the test by re-creating.
    g.vars.phase = 0; // 0 = bidding, 1 = playing
    g.vars.bid0 = -1;
    g.vars.bid1 = -1;
    g.vars.bid2 = -1;
    g.vars.highBid = 0;
    g.vars.landlord = -1;
    g.flow.actor = 0;
    g.vars.lastType = 0;
    g.vars.lastRank = 0;
    g.vars.lastLen = 0;
    g.vars.passCount = 0;
}
function draw(g, p) { const id = g.shared.shoe.items.pop(); if (id === undefined)
    return; area(g, p, 'hand').items.push(id); entity(g, id).area = 'hand'; }
function handRanks(g, p) {
    return inArea(g, p, 'hand').map((e) => ({ id: e.id, rank: String(e.data.rank), v: Number(e.data.v), suit: String(e.data.suit ?? '') }));
}
/** Classify a set of card values into a 牌型, or null if illegal. */
export function classify(vals) {
    const n = vals.length;
    if (n === 0)
        return null;
    vals = [...vals].sort((a, b) => a - b);
    const count = new Map();
    for (const v of vals)
        count.set(v, (count.get(v) ?? 0) + 1);
    const groups = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const maxCount = groups[0][1];
    const ranks = groups.map((x) => x[0]);
    if (n === 1)
        return { type: 'single', rank: vals[0], len: 1, size: 1 };
    if (n === 2 && maxCount === 2)
        return { type: 'pair', rank: ranks[0], len: 1, size: 2 };
    if (n === 3 && maxCount === 3)
        return { type: 'triple', rank: ranks[0], len: 1, size: 3 };
    if (n === 4 && maxCount === 4)
        return { type: 'bomb', rank: ranks[0], len: 1, size: 4 };
    if (n === 2 && vals[0] === 16 && vals[1] === 17)
        return { type: 'rocket', rank: 99, len: 1, size: 2 };
    // triple + single
    if (n === 4 && maxCount === 3)
        return { type: 'triple1', rank: groups[0][0], len: 1, size: 4 };
    // triple + pair
    if (n === 5 && maxCount === 3 && groups[1]?.[1] === 2)
        return { type: 'triple2', rank: groups[0][0], len: 1, size: 5 };
    // straight (>=5 consecutive singles, no 2/小王/大王, all distinct)
    if (n >= 5 && maxCount === 1 && vals[n - 1] <= 14 && vals[n - 1] - vals[0] === n - 1)
        return { type: 'straight', rank: vals[n - 1], len: n, size: n };
    // pair straight (>=3 consecutive pairs)
    if (n >= 6 && n % 2 === 0 && groups.every((x) => x[1] === 2) && groups[groups.length - 1][0] <= 14 && groups[groups.length - 1][0] - groups[0][0] === groups.length - 1)
        return { type: 'pairstraight', rank: groups[groups.length - 1][0], len: groups.length, size: n };
    // four-with-two: four of a kind + 2 singles (n=6) or + 2 pairs (n=8)
    const quad = groups.find((x) => x[1] === 4);
    if (quad) {
        const rest = vals.filter((v) => v !== quad[0]);
        if (n === 6 && rest.length === 2)
            return { type: 'four2single', rank: quad[0], len: 1, size: 6 };
        if (n === 8 && rest.length === 4 && rest.filter((v) => v === rest[0]).length === 2 && rest.filter((v) => v === rest[2]).length === 2) {
            // two distinct pairs
            const rc = new Map();
            for (const v of rest)
                rc.set(v, (rc.get(v) ?? 0) + 1);
            if (rc.size === 2 && [...rc.values()].every((c) => c === 2))
                return { type: 'four2pair', rank: quad[0], len: 1, size: 8 };
        }
    }
    // airplane: 2+ consecutive triples (no 2/小王/大王), optionally with wings (n extra singles/pairs)
    const triples = groups.filter((x) => x[1] >= 3).map((x) => x[0]).sort((a, b) => a - b);
    // find longest run of consecutive triples with rank <= 14
    let bestRun = [];
    let run = [];
    for (const t of triples) {
        if (t > 14) {
            run = [];
            continue;
        }
        if (run.length && t === run[run.length - 1] + 1)
            run.push(t);
        else
            run = [t];
        if (run.length > bestRun.length)
            bestRun = [...run];
    }
    if (bestRun.length >= 2) {
        const core = bestRun.length * 3;
        // pure airplane (all cards are the triples)
        if (n === core)
            return { type: 'airplane', rank: bestRun[bestRun.length - 1], len: bestRun.length, size: n };
        // airplane + single wings (one per triple)
        if (n === core + bestRun.length) {
            const wingCount = n - core;
            const used = new Map();
            for (const t of bestRun)
                used.set(t, 3);
            let ok = true;
            for (const v of vals) {
                const u = used.get(v) ?? 0;
                if (u < 3) { /* wing */ }
            }
            void wingCount;
            void ok;
            // wings are exactly the cards not among the triple ranks
            const wingCards = vals.filter((v) => !bestRun.includes(v));
            if (wingCards.length === bestRun.length)
                return { type: 'airplane1', rank: bestRun[bestRun.length - 1], len: bestRun.length, size: n };
        }
        // airplane + pair wings (n === core + bestRun.length*2)
        if (n === core + bestRun.length * 2) {
            const wingCards = vals.filter((v) => !bestRun.includes(v));
            const wc = new Map();
            for (const v of wingCards)
                wc.set(v, (wc.get(v) ?? 0) + 1);
            if (wingCards.length === bestRun.length * 2 && [...wc.values()].every((c) => c === 2))
                return { type: 'airplane2', rank: bestRun[bestRun.length - 1], len: bestRun.length, size: n };
        }
    }
    return null;
}
export function beats(play, last) {
    if (play.type === 'rocket')
        return true;
    if (last.type === 'rocket')
        return false;
    if (play.type === 'bomb' && last.type !== 'bomb')
        return true;
    if (last.type === 'bomb' && play.type !== 'bomb')
        return false;
    if (play.type !== last.type || play.len !== last.len)
        return false;
    return play.rank > last.rank;
}
export const doudizhu = {
    id: 'doudizhu', title: '斗地主', minSeats: 3, maxSeats: 3,
    create(seed) {
        const cards = {};
        for (const k of Object.keys(DEFS))
            cards[k] = DEFS[k];
        const g = buildGame({ seed, seats: 3, cards: cards, areas: [{ id: 'deck' }, { id: 'hand' }, { id: 'discard' }], shared: ['shoe', 'bottom'], heroStats: () => ({}) });
        build(g);
        return g;
    },
    view(g, viewer) {
        const bidding = (g.vars.phase ?? 0) === 0;
        const last = (g.vars.lastType ?? 0) > 0 ? `上一手 ${g.vars.lastRank}` : '自由出牌';
        const landlord = g.vars.landlord ?? -1;
        const seats = g.players.map((p) => ({
            seat: p.id, name: p.name, alive: true,
            status: [p.id === landlord ? '地主' : (landlord >= 0 ? '农民' : `叫分 ${g.vars[`bid${p.id}`] ?? '-'}`), `剩 ${inArea(g, p.id, 'hand').length}`],
            handCount: inArea(g, p.id, 'hand').length,
            hand: viewer === p.id ? inArea(g, p.id, 'hand').map((e) => ({ ...cardView(e), note: String(e.data.rank) })) : [],
        }));
        const isTurn = viewer !== null && g.flow.actor === viewer && !g.over;
        return {
            game: 'doudizhu', title: '斗地主', you: viewer ?? -1, seats,
            table: g.shared.bottom.items.map((id) => cardView(entity(g, id))),
            chips: bidding ? [`叫地主`, `最高 ${g.vars.highBid ?? 0} 分`] : [last, `连过 ${g.vars.passCount}`],
            turn: { actor: g.flow.actor ?? null, step: bidding ? '叫地主' : '出牌', round: 1 },
            prompt: isTurn ? (bidding
                ? { yours: true, text: '叫地主（0=不叫，1-3 分）', actions: [{ type: 'bid', label: '不叫' }, { type: 'bid1', label: '1 分' }, { type: 'bid2', label: '2 分' }, { type: 'bid3', label: '3 分' }] }
                : { yours: true, text: `${last} · 出牌或过`, actions: [{ type: 'pass', label: '过' }] }) : null,
            over: g.over ? { winner: g.over.winner, text: (g.over.winner === 'draw' ? '平局' : `${g.players[g.over.winner]?.name} 胜`) + ((g.vars.score ?? 0) > 0 ? ` (底分 ${g.vars.base ?? 1} × 倍数 ${g.vars.multiplier ?? 1} = ${g.vars.score})` : '') } : null,
        };
    },
    intent(g, msg, seat) {
        if (g.over)
            return 'game over';
        if (g.flow.actor !== seat)
            return 'not your turn';
        // BIDDING phase
        if ((g.vars.phase ?? 0) === 0) {
            let bid = 0;
            if (msg.type === 'bid')
                bid = Number(msg.value ?? 0);
            else if (msg.type === 'bid1')
                bid = 1;
            else if (msg.type === 'bid2')
                bid = 2;
            else if (msg.type === 'bid3')
                bid = 3;
            else
                return 'bidding: bid 0-3';
            if (bid < 0 || bid > 3)
                return 'bid must be 0-3';
            if (bid > 0 && bid <= (g.vars.highBid ?? 0))
                return 'bid must exceed current high';
            g.vars[`bid${seat}`] = bid;
            if (bid > (g.vars.highBid ?? 0)) {
                g.vars.highBid = bid;
                g.vars.landlord = seat;
            }
            // bidding ends when someone bids 3, or all three have bid
            const allBid = (g.vars.bid0 ?? -1) >= 0 && (g.vars.bid1 ?? -1) >= 0 && (g.vars.bid2 ?? -1) >= 0;
            if (bid === 3 || allBid) {
                if ((g.vars.landlord ?? -1) < 0)
                    return 'all passed'; // nobody bid (caller may redeal)
                // award bottom cards to the landlord, then start play from the landlord
                const landlord = g.vars.landlord;
                for (const id of g.shared.bottom.items.slice()) {
                    area(g, landlord, 'hand').items.push(id);
                    entity(g, id).owner = landlord;
                    entity(g, id).area = 'hand';
                }
                g.shared.bottom.items = [];
                g.vars.phase = 1;
                g.flow.actor = landlord;
                g.vars.base = Math.max(1, g.vars.highBid ?? 1);
                g.vars.multiplier = 1;
                g.vars.plays0 = 0;
                g.vars.plays1 = 0;
                g.vars.plays2 = 0;
            }
            else {
                g.flow.actor = (seat + 1) % 3;
            }
            return undefined;
        }
        const myRanks = handRanks(g, seat);
        if (msg.type === 'pass') {
            if ((g.vars.lastType ?? 0) === 0)
                return 'must play (leading)';
            const pc = (g.vars.passCount ?? 0) + 1;
            if (pc >= 2) {
                g.vars.lastType = 0;
                g.vars.lastRank = 0;
                g.vars.lastLen = 0;
                g.vars.passCount = 0;
            }
            else
                g.vars.passCount = pc;
            g.flow.actor = (seat + 1) % 3;
            return undefined;
        }
        if (msg.type === 'play') {
            const uids = msg.uids ?? [];
            const chosen = myRanks.filter((r) => uids.includes(r.id));
            if (chosen.length !== uids.length)
                return 'invalid cards';
            const play = classify(chosen.map((c) => c.v));
            if (!play)
                return '非法牌型';
            const last = { type: g.vars.lastPlayType, rank: g.vars.lastRank ?? 0, len: g.vars.lastLen ?? 0, size: 0 };
            if ((g.vars.lastType ?? 0) > 0) {
                const lastPlay = { type: String(g.vars.lastPlayType ?? ''), rank: g.vars.lastRank ?? 0, len: g.vars.lastLen ?? 0, size: 0 };
                if (!beats(play, lastPlay))
                    return '压不过上一手';
                void last;
            }
            // remove from hand
            for (const id of uids) {
                area(g, seat, 'hand').items = area(g, seat, 'hand').items.filter((x) => x !== id);
                entity(g, id).area = 'discard';
                g.shared.bottom.items.push(id);
            }
            g.vars.lastType = 1;
            g.vars.lastPlayType = play.type;
            g.vars.lastRank = play.rank;
            g.vars.lastLen = play.len;
            g.vars.passCount = 0;
            g.vars[`plays${seat}`] = (g.vars[`plays${seat}`] ?? 0) + 1;
            // bomb / rocket double the multiplier
            if (play.type === 'bomb' || play.type === 'rocket')
                g.vars.multiplier = (g.vars.multiplier ?? 1) * 2;
            if (inArea(g, seat, 'hand').length === 0) {
                // SPRING: landlord wins with farmers having played 0 cards, or a farmer wins with landlord only
                // having played once (反春). Both add ×2.
                const landlord = g.vars.landlord;
                const farmers = [0, 1, 2].filter((i) => i !== landlord);
                let spring = false;
                if (seat === landlord && farmers.every((f) => (g.vars[`plays${f}`] ?? 0) === 0))
                    spring = true;
                if (seat !== landlord && (g.vars[`plays${landlord}`] ?? 0) <= 1)
                    spring = true;
                if (spring)
                    g.vars.multiplier = (g.vars.multiplier ?? 1) * 2;
                g.vars.score = (g.vars.base ?? 1) * (g.vars.multiplier ?? 1);
                g.over = { winner: seat };
                return undefined;
            }
            g.flow.actor = (seat + 1) % 3;
            return undefined;
        }
        return 'unknown';
    },
};
registerGame(doudizhu);
//# sourceMappingURL=doudizhu.js.map