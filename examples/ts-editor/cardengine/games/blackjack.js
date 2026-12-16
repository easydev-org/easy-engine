import { entity, area } from '../state.js';
import { registerGame } from './module.js';
import { buildGame, makeCard, shuffleIds, cardView } from './lib.js';
const CARDS = {};
for (const r of ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'])
    CARDS[`c_${r}`] = { key: `c_${r}`, name: r, kind: 'card', data: { rank: r } };
const SUITS = ['♠', '♥', '♣', '♦'];
export function bjValue(g, ids) {
    let total = 0, aces = 0;
    for (const id of ids) {
        const e = entity(g, id);
        if (!e)
            continue;
        const r = String(e.data.rank);
        if (r === 'A') {
            aces++;
            total += 11;
        }
        else if (r === 'K' || r === 'Q' || r === 'J' || r === '10')
            total += 10;
        else
            total += Number(r) || 0;
    }
    while (total > 21 && aces > 0) {
        total -= 10;
        aces--;
    }
    return total;
}
function rankVal(g, id) { const r = String(entity(g, id)?.data.rank); return r === 'A' ? 11 : ['K', 'Q', 'J', '10'].includes(r) ? 10 : Number(r) || 0; }
function buildDeck(g, copies) {
    for (let c = 0; c < copies; c++)
        for (const key of Object.keys(CARDS)) {
            const r = key.slice(2);
            for (let s = 0; s < 4; s++)
                makeCard(g, 0, CARDS[key], SUITS[s], r);
        }
    const shoe = g.shared.shoe;
    for (const id of area(g, 0, 'deck').items.slice()) {
        const e = entity(g, id);
        e.area = 'shoe';
        area(g, 0, 'deck').items = area(g, 0, 'deck').items.filter((x) => x !== id);
        shoe.items.push(id);
    }
    shuffleIds(g, shoe.items);
}
function drawCard(g) { const id = g.shared.shoe.items.shift(); if (id === undefined)
    return undefined; entity(g, id).area = 'dealt'; return id; }
function box(g) { return g.box; }
export const blackjack = {
    id: 'blackjack', title: '21点 Blackjack', minSeats: 1, maxSeats: 6,
    create(seed, seats = 2) {
        const g = buildGame({ seed, seats, cards: CARDS, areas: [{ id: 'deck', order: 'top' }, { id: 'hand', order: 'end' }, { id: 'discard' }], shared: ['shoe', 'dealer'], heroStats: () => ({}) });
        buildDeck(g, 4);
        g.box = { hands: [], dealer: [], active: 0, phase: 0, nextHandId: 1, insuranceOpen: false, insurance: {} };
        for (const p of g.players)
            p.resources.chips = { cur: 100, max: 100 };
        // each seat antes one hand with a base bet of 10
        for (let i = 0; i < seats; i++)
            newHand(g, i, 10);
        // deal one card to each hand, then the dealer's up card, then a second card to each hand, then dealer hole
        const b = box(g);
        for (let round = 0; round < 2; round++) {
            for (const h of b.hands) {
                const c = drawCard(g);
                if (c !== undefined)
                    h.cards.push(c);
            }
            const d = drawCard(g);
            if (d !== undefined)
                b.dealer.push(d);
        }
        b.phase = 0;
        g.flow.actor = 0;
        b.active = 0;
        // dealer up card is dealer[0]; if it is an Ace, insurance is offered before play
        b.insuranceOpen = b.dealer[0] !== undefined && String(entity(g, b.dealer[0])?.data.rank) === 'A';
        advanceToPlayableHand(g);
        return g;
    },
    view(g, viewer) {
        const b = box(g);
        const reveal = b.phase >= 1;
        const dealerCards = b.dealer.map((id, i) => (i === 1 && !reveal) ? { uid: id, name: '?', kind: 'hidden' } : cardView(entity(g, id)));
        const seats = g.players.map((p) => {
            const myHands = b.hands.filter((h) => h.seat === p.id);
            const status = [`筹码 ${p.resources.chips?.cur ?? 0}`];
            for (const h of myHands) {
                const v = bjValue(g, h.cards);
                status.push(`手 ${v}${h.doubled ? '×2' : ''}${v > 21 ? '💥' : ''}`);
            }
            return {
                seat: p.id, name: p.name, alive: true, status,
                handCount: myHands.reduce((s, h) => s + h.cards.length, 0),
                hand: viewer === p.id ? myHands.flatMap((h) => h.cards.map((id) => cardView(entity(g, id)))) : [],
            };
        });
        const me = viewer ?? -1;
        const myHands = me >= 0 ? b.hands.filter((h) => h.seat === me) : [];
        const cur = b.hands[b.active];
        const myTurn = b.phase === 0 && cur !== undefined && cur.seat === me && !cur.done;
        const cv = cur ? bjValue(g, cur.cards) : 0;
        const isPair = cur ? cur.cards.length === 2 && rankVal(g, cur.cards[0]) === rankVal(g, cur.cards[1]) : false;
        const actions = myTurn ? [
            { type: 'hit', label: '要牌' }, { type: 'stand', label: '停牌' },
            ...(cur && cur.cards.length === 2 && (g.players[me].resources.chips.cur >= cur.bet) ? [{ type: 'double', label: '双倍' }] : []),
            ...(isPair && myHands.length < 4 && (g.players[me].resources.chips.cur >= (cur?.bet ?? 0)) ? [{ type: 'split', label: '分牌' }] : []),
        ] : [];
        return {
            game: 'blackjack', title: '21点', you: me, seats, table: dealerCards,
            chips: [`庄家 ${reveal ? bjValue(g, b.dealer) : '?'}`, `牌靴 ${g.shared.shoe.items.length}`, `底注 10`],
            turn: { actor: b.phase === 0 ? (cur?.seat ?? null) : null, step: b.phase === 0 ? '要牌/停牌' : (b.phase === 1 ? '庄家' : '结束'), round: 1 },
            prompt: myTurn ? { yours: true, text: `你的点数 ${cv}${cur.doubled ? ' (已双倍)' : ''}`, actions } : null,
            over: b.phase === 2 ? { winner: 'draw', text: resultText(g) } : null,
        };
    },
    intent(g, msg, seat) {
        const b = box(g);
        if (b.phase !== 0)
            return 'round over';
        const cur = b.hands[b.active];
        if (!cur || cur.seat !== seat || cur.done)
            return 'not your turn';
        const chips = g.players[seat].resources.chips;
        if (msg.type === 'insurance') {
            if (!b.insuranceOpen)
                return 'insurance not offered';
            if (b.insurance[seat])
                return 'already insured';
            const ins = Math.min(Math.floor(cur.bet / 2), chips.cur);
            chips.cur -= ins;
            b.insurance[seat] = ins;
            return undefined;
        }
        if (msg.type === 'decline-insurance') {
            b.insuranceOpen = false;
            return undefined;
        }
        if (msg.type === 'surrender') {
            if (cur.cards.length !== 2 || cur.split)
                return 'surrender only on the first two cards of an unsplit hand';
            cur.surrendered = true;
            cur.done = true;
            afterAction(g);
            return undefined;
        }
        if (msg.type === 'hit') {
            const c = drawCard(g);
            if (c !== undefined)
                cur.cards.push(c);
            if (bjValue(g, cur.cards) >= 21)
                cur.done = true;
            afterAction(g);
            return undefined;
        }
        if (msg.type === 'stand') {
            cur.done = true;
            afterAction(g);
            return undefined;
        }
        if (msg.type === 'double') {
            if (cur.cards.length !== 2)
                return 'double only on the first two cards';
            if (chips.cur < cur.bet)
                return 'not enough chips to double';
            chips.cur -= cur.bet;
            g.vars.pot = (g.vars.pot ?? 0) + cur.bet;
            cur.bet *= 2;
            cur.doubled = true;
            const c = drawCard(g);
            if (c !== undefined)
                cur.cards.push(c);
            cur.done = true;
            afterAction(g);
            return undefined;
        }
        if (msg.type === 'split') {
            if (cur.cards.length !== 2 || rankVal(g, cur.cards[0]) !== rankVal(g, cur.cards[1]))
                return 'split needs a pair';
            if (chips.cur < cur.bet)
                return 'not enough chips to split';
            if (b.hands.filter((h) => h.seat === seat).length >= 4)
                return 'max 4 hands';
            chips.cur -= cur.bet;
            g.vars.pot = (g.vars.pot ?? 0) + cur.bet; // new hand's bet
            const moved = cur.cards.pop();
            const nh = { id: b.nextHandId++, seat, cards: [moved], bet: cur.bet, done: false, doubled: false, split: true };
            cur.split = true;
            // deal one to each of the two hands
            const c1 = drawCard(g);
            if (c1 !== undefined)
                cur.cards.push(c1);
            const c2 = drawCard(g);
            if (c2 !== undefined)
                nh.cards.push(c2);
            const idx = b.hands.indexOf(cur);
            b.hands.splice(idx + 1, 0, nh);
            afterAction(g);
            return undefined;
        }
        return 'unknown action';
    },
};
function newHand(g, seat, bet) {
    const b = box(g);
    const chips = g.players[seat].resources.chips;
    const actual = Math.min(bet, chips.cur);
    chips.cur -= actual;
    g.vars.pot = (g.vars.pot ?? 0) + actual;
    const h = { id: b.nextHandId++, seat, cards: [], bet: actual, done: false, doubled: false, split: false };
    b.hands.push(h);
    return h;
}
/** Move to the next hand needing action; when all done, dealer plays and hands are paid out. */
function afterAction(g) {
    const b = box(g);
    // mark hands at 21/bust as done
    for (const h of b.hands)
        if (!h.done && h.cards.length >= 2 && bjValue(g, h.cards) >= 21)
            h.done = true;
    advanceToPlayableHand(g);
}
function advanceToPlayableHand(g) {
    const b = box(g);
    // find next not-done hand
    let idx = b.hands.findIndex((h, i) => i >= b.active && !h.done);
    if (idx < 0)
        idx = b.hands.findIndex((h) => !h.done);
    if (idx < 0) {
        resolveDealerAndPay(g);
        return;
    }
    b.active = idx;
    g.flow.actor = b.hands[idx].seat;
}
function resolveDealerAndPay(g) {
    const b = box(g);
    b.phase = 1;
    while (bjValue(g, b.dealer) < 17) {
        const c = drawCard(g);
        if (c === undefined)
            break;
        b.dealer.push(c);
    }
    const dv = bjValue(g, b.dealer);
    const dBlackjack = b.dealer.length === 2 && dv === 21;
    // INSURANCE: if the dealer has blackjack, insured players are paid 2:1 on their insurance stake
    if (dBlackjack) {
        for (const [seatStr, ins] of Object.entries(b.insurance)) {
            if (ins > 0)
                g.players[Number(seatStr)].resources.chips.cur += ins * 3;
        }
    } // return stake + 2:1 win
    else {
        for (const [seatStr, ins] of Object.entries(b.insurance)) {
            if (ins > 0)
                g.players[Number(seatStr)].resources.chips.cur += ins;
        }
    } // no blackjack: return stake
    let bestDelta = -Infinity, bestSeat = 'draw';
    for (const h of b.hands) {
        const v = bjValue(g, h.cards);
        if (h.surrendered) {
            g.players[h.seat].resources.chips.cur += Math.floor(h.bet / 2);
            const d0 = Math.floor(h.bet / 2) - h.bet;
            if (d0 > bestDelta) {
                bestDelta = d0;
                bestSeat = h.seat;
            }
            continue;
        }
        const pj = h.cards.length === 2 && v === 21 && !h.split;
        let payout = 0; // net change to chips
        if (v > 21)
            payout = 0; // bust: loses the already-committed bet
        else if (pj && !dBlackjack)
            payout = Math.floor(h.bet * 2.5); // 3:2 → return bet + 1.5×bet
        else if (dBlackjack)
            payout = 0;
        else if (dv > 21 || v > dv)
            payout = h.bet * 2;
        else if (v === dv)
            payout = h.bet; // push
        else
            payout = 0;
        g.players[h.seat].resources.chips.cur += payout;
        const delta = payout - h.bet;
        if (delta > bestDelta) {
            bestDelta = delta;
            bestSeat = h.seat;
        }
    }
    g.vars.winner = typeof bestSeat === 'number' ? bestSeat : -2;
    g.over = { winner: typeof bestSeat === 'number' ? bestSeat : 'draw' };
    b.phase = 2;
}
function resultText(g) {
    const b = box(g);
    const dv = bjValue(g, b.dealer);
    return `庄家 ${dv}。` + g.players.map((p) => { const hs = b.hands.filter((h) => h.seat === p.id); return `${p.name}:${hs.map((h) => bjValue(g, h.cards)).join('/')} (筹码${p.resources.chips?.cur})`; }).join('  ');
}
registerGame(blackjack);
//# sourceMappingURL=blackjack.js.map