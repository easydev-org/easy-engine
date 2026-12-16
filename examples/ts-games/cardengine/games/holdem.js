import { area, inArea, entity } from '../state.js';
import { registerGame } from './module.js';
import { buildGame, shuffleIds, cardView } from './lib.js';
const SUITS = ['♠', '♥', '♣', '♦'];
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const RV = { '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14 };
const DEFS = {};
for (const s of SUITS)
    for (const r of RANKS)
        DEFS[`c${s}${r}`] = { key: `c${s}${r}`, name: r, kind: 'holdem' };
function postBlind(g, seat, amount) {
    const chips = g.players[seat].resources.chips;
    const pay = Math.min(chips.cur, amount);
    chips.cur -= pay;
    g.vars.pot = (g.vars.pot ?? 0) + pay;
    g.vars[`bet${seat}`] = (g.vars[`bet${seat}`] ?? 0) + pay;
    g.vars[`contrib${seat}`] = (g.vars[`contrib${seat}`] ?? 0) + pay;
}
function build(g, seats) {
    const shoe = g.shared.shoe;
    for (const s of SUITS)
        for (const r of RANKS) {
            const id = g.counters.nextId++;
            g.entities.set(id, { id, def: `c${s}${r}`, name: r, owner: 0, area: 'deck', stats: {}, tags: new Set(), data: { kind: 'holdem', rank: r, v: RV[r], suit: s }, damage: 0 });
            shoe.items.push(id);
        }
    shuffleIds(g, shoe.items);
    g.vars.pot = 0;
    g.vars.street = 0;
    g.vars.bet = 0;
    g.vars.currentBet = 0;
    g.vars.actedCount = 0;
    g.vars.dealer = 0;
    for (const p of g.players) {
        p.resources.chips = { cur: 100, max: 100 };
        g.vars[`fold${p.id}`] = 0;
        g.vars[`contrib${p.id}`] = 0;
        g.vars[`bet${p.id}`] = 0;
        g.vars[`acted${p.id}`] = 0;
    }
    // deal 2 hole cards each
    for (let i = 0; i < seats; i++)
        for (let k = 0; k < 2; k++)
            hole(g, i);
    // POST BLINDS from chips: small blind = dealer+1, big blind = dealer+2
    const sb = (g.vars.dealer + 1) % seats, bb = (g.vars.dealer + 2) % seats;
    postBlind(g, sb, 5);
    postBlind(g, bb, 10);
    g.vars.currentBet = 10;
    g.vars.bigBlind = bb;
    g.flow.actor = (bb + 1) % seats; // under-the-gun acts first preflop
}
function hole(g, p) { const id = g.shared.shoe.items.pop(); area(g, p, 'hand').items.push(id); entity(g, id).area = 'hand'; }
function community(g) { return g.shared.board.items; }
/** Evaluate best 5 of up to 7 cards → [category, tiebreak...]; higher is better. */
export function evalHand(cards) {
    const vs = cards.map((c) => c.v).sort((a, b) => b - a);
    const bySuit = {};
    for (const c of cards)
        (bySuit[c.suit] ??= []).push(c.v);
    const flush = Object.values(bySuit).find((s) => s.length >= 5)?.sort((a, b) => b - a);
    const uniq = [...new Set(vs)].sort((a, b) => b - a);
    const straightHigh = (arr) => {
        const s = [...new Set(arr)].sort((a, b) => b - a);
        let run = 1;
        for (let i = 1; i < s.length; i++) {
            if (s[i] === s[i - 1] - 1)
                run++;
            else
                run = 1;
            if (run >= 5)
                return s[i - 1];
        }
        if (s.includes(14) && s.includes(5) && s.includes(4) && s.includes(3) && s.includes(2))
            return 5; // wheel
        return 0;
    };
    const sf = flush ? straightHigh(flush) : 0;
    if (sf)
        return [8, sf];
    const counts = new Map();
    for (const v of vs)
        counts.set(v, (counts.get(v) ?? 0) + 1);
    const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
    const sh = straightHigh(vs);
    if (sh)
        return [4, sh];
    if (flush)
        return [5, ...flush.slice(0, 5)];
    const quad = groups.find((x) => x[1] === 4);
    if (quad) {
        const kick = groups.find((x) => x[0] !== quad[0]);
        return [7, quad[0], kick?.[0] ?? 0];
    }
    const trips = groups.filter((x) => x[1] === 3).map((x) => x[0]);
    const pairs = groups.filter((x) => x[1] === 2).map((x) => x[0]);
    if (trips.length >= 2)
        return [6, trips[0], trips[1]];
    if (trips.length === 1 && pairs.length >= 1)
        return [6, trips[0], pairs[0]];
    if (pairs.length >= 2)
        return [2, pairs[0], pairs[1], Math.max(...uniq.filter((v) => v !== pairs[0] && v !== pairs[1]))];
    if (trips.length === 1)
        return [3, trips[0], ...uniq.filter((v) => v !== trips[0]).slice(0, 2)];
    if (pairs.length === 1)
        return [1, pairs[0], ...uniq.filter((v) => v !== pairs[0]).slice(0, 3)];
    return [0, ...uniq.slice(0, 5)];
}
function cmp(a, b) { for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d)
        return d;
} return 0; }
function cardsOf(g, p) { return [...inArea(g, p, 'hand'), ...community(g).map((id) => entity(g, id))].map((e) => ({ v: Number(e.data.v), suit: String(e.data.suit) })); }
function nextActor(g, from) {
    const n = g.players.length;
    let a = (from + 1) % n;
    let guard = 0;
    while ((g.vars[`fold${a}`] ?? 0) === 1 && guard++ < n)
        a = (a + 1) % n;
    return a;
}
function aliveSeats(g) { return g.players.map((p) => p.id).filter((id) => (g.vars[`fold${id}`] ?? 0) === 0); }
function street(g) {
    const st = (g.vars.street ?? 0);
    if (st === 0) {
        for (let i = 0; i < 3; i++)
            dealBoard(g);
        g.vars.street = 1;
    }
    else if (st === 1) {
        dealBoard(g);
        g.vars.street = 2;
    }
    else if (st === 2) {
        dealBoard(g);
        g.vars.street = 3;
    }
    else {
        showdown(g);
        return;
    }
    g.vars.currentBet = 0;
    g.vars.actedCount = 0;
    for (const p of g.players) {
        g.vars[`bet${p.id}`] = 0;
        g.vars[`acted${p.id}`] = 0;
    }
    g.flow.actor = nextActor(g, g.vars.dealer);
}
function dealBoard(g) { const id = g.shared.shoe.items.pop(); g.shared.board.items.push(id); entity(g, id).area = 'board'; }
function showdown(g) {
    const seats = g.players.map((p) => p.id);
    const contrib = (id) => g.vars[`contrib${id}`] ?? 0;
    const folded = (id) => (g.vars[`fold${id}`] ?? 0) === 1;
    // build side pots: sort distinct contribution levels among ALL contributors
    const levels = [...new Set(seats.map(contrib).filter((c) => c > 0))].sort((a, b) => a - b);
    const scoreOf = new Map();
    for (const id of seats)
        scoreOf.set(id, folded(id) ? [-1] : evalHand(cardsOf(g, id)));
    const winnings = {};
    let prev = 0;
    let bestOverall = -1;
    for (const level of levels) {
        // pot slice = (level - prev) * number of players who contributed at least `level`
        const contributors = seats.filter((id) => contrib(id) >= level).length;
        const slice = (level - prev) * contributors;
        // eligible winners: not folded AND contributed >= level
        const eligible = seats.filter((id) => contrib(id) >= level && !folded(id));
        if (eligible.length && slice > 0) {
            let win = eligible[0];
            for (const id of eligible)
                if (cmp(scoreOf.get(id), scoreOf.get(win)) > 0)
                    win = id;
            winnings[win] = (winnings[win] ?? 0) + slice;
        }
        prev = level;
    }
    // award
    for (const [id, amt] of Object.entries(winnings)) {
        g.players[Number(id)].resources.chips.cur += amt;
    }
    // overall winner = seat that won the most chips (for the `over` projection)
    let best = -1, bestAmt = 0;
    for (const [id, amt] of Object.entries(winnings))
        if (amt > bestAmt) {
            bestAmt = amt;
            best = Number(id);
        }
    for (const id of seats)
        if (scoreOf.get(id)[0] >= 0 && cmp(scoreOf.get(id), scoreOf.get(best >= 0 ? best : seats[0])) >= 0 && best < 0)
            best = id;
    bestOverall = best;
    g.over = { winner: bestOverall >= 0 ? bestOverall : 'draw' };
}
export const holdem = {
    id: 'holdem', title: '德州扑克 Texas Hold\'em', minSeats: 2, maxSeats: 6,
    create(seed, seats = 2) {
        const cards = {};
        for (const k of Object.keys(DEFS))
            cards[k] = DEFS[k];
        const g = buildGame({ seed, seats, cards: cards, areas: [{ id: 'deck' }, { id: 'hand' }], shared: ['shoe', 'board'], heroStats: () => ({}) });
        build(g, seats);
        return g;
    },
    view(g, viewer) {
        const seats = g.players.map((p) => ({
            seat: p.id, name: p.name, alive: (g.vars[`fold${p.id}`] ?? 0) === 0,
            status: [`筹码 ${p.resources.chips?.cur ?? 0}`, (g.vars[`fold${p.id}`] ?? 0) ? '弃牌' : ''].filter(Boolean),
            handCount: inArea(g, p.id, 'hand').length,
            hand: viewer === p.id ? inArea(g, p.id, 'hand').map((e) => ({ ...cardView(e), suit: String(e.data.suit), note: String(e.data.rank) })) : [],
        }));
        const streets = ['翻牌前', '翻牌', '转牌', '河牌'];
        const isTurn = viewer !== null && g.flow.actor === viewer && !g.over && (g.vars[`fold${viewer}`] ?? 0) === 0;
        const toCall = (g.vars.currentBet ?? 0) - (g.vars[`bet${viewer ?? -1}`] ?? 0);
        return {
            game: 'holdem', title: '德州扑克', you: viewer ?? -1, seats,
            table: community(g).map((id) => { const e = entity(g, id); return { ...cardView(e), suit: String(e.data.suit), note: String(e.data.rank) }; }),
            chips: [streets[g.vars.street ?? 0] ?? '?', `底池 ${g.vars.pot ?? 0}`, `跟注 ${toCall}`],
            turn: { actor: g.flow.actor ?? null, step: streets[g.vars.street ?? 0] ?? '', round: (g.vars.street ?? 0) + 1 },
            prompt: isTurn ? { yours: true, text: `底池 ${g.vars.pot ?? 0}，需跟 ${toCall}`, actions: [{ type: 'fold', label: '弃牌' }, { type: 'call', label: '跟注' }, { type: 'raise', label: '加注' }] } : null,
            over: g.over ? { winner: g.over.winner, text: g.over.winner === 'draw' ? '平局' : `${g.players[g.over.winner]?.name} 赢得底池` } : null,
        };
    },
    intent(g, msg, seat) {
        if (g.over)
            return 'game over';
        if (g.flow.actor !== seat)
            return 'not your turn';
        if ((g.vars[`fold${seat}`] ?? 0) === 1)
            return '你已弃牌';
        const chips = g.players[seat].resources.chips;
        if (msg.type === 'fold') {
            g.vars[`fold${seat}`] = 1;
        }
        else if (msg.type === 'call') {
            const toCall = Math.min(chips.cur, (g.vars.currentBet ?? 0) - (g.vars[`bet${seat}`] ?? 0));
            chips.cur -= toCall;
            g.vars.pot = (g.vars.pot ?? 0) + toCall;
            g.vars[`bet${seat}`] = (g.vars[`bet${seat}`] ?? 0) + toCall;
            g.vars[`contrib${seat}`] = (g.vars[`contrib${seat}`] ?? 0) + toCall;
        }
        else if (msg.type === 'raise') {
            for (const p of g.players)
                g.vars[`acted${p.id}`] = 0;
            g.vars[`acted${seat}`] = 1;
            const target = (g.vars.currentBet ?? 0) + 10;
            const add = Math.min(chips.cur, target - (g.vars[`bet${seat}`] ?? 0));
            chips.cur -= add;
            g.vars.pot = (g.vars.pot ?? 0) + add;
            g.vars[`bet${seat}`] = (g.vars[`bet${seat}`] ?? 0) + add;
            g.vars.currentBet = Math.max(g.vars.currentBet ?? 0, g.vars[`bet${seat}`] ?? 0);
            g.vars.actedCount = 0;
            g.vars[`contrib${seat}`] = (g.vars[`contrib${seat}`] ?? 0) + add;
        }
        else
            return 'unknown';
        // if only one player remains, they win
        if (aliveSeats(g).length === 1) {
            g.over = { winner: aliveSeats(g)[0] };
            return undefined;
        }
        // mark acted; betting round completes when every alive, non-all-in player has acted AND matched
        g.vars[`acted${seat}`] = 1;
        const alive = aliveSeats(g);
        const allMatched = alive.every((id) => (g.players[id].resources.chips.cur === 0) || (g.vars[`bet${id}`] ?? 0) >= (g.vars.currentBet ?? 0));
        const allActed = alive.every((id) => (g.vars[`acted${id}`] ?? 0) === 1);
        if (alive.length <= 1) {
            g.over = { winner: alive[0] };
            return undefined;
        }
        if (allActed && allMatched) {
            g.vars.bet = 0;
            street(g);
        }
        else
            g.flow.actor = nextActor(g, seat);
        return undefined;
    },
};
registerGame(holdem);
//# sourceMappingURL=holdem.js.map