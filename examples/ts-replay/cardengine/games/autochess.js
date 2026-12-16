import { area, inArea, entity } from '../state.js';
import { registerGame } from './module.js';
import { buildGame } from './lib.js';
import { randInt } from '../state.js';
const UNITS = [
    { key: 'u_wolf', name: '狼', atk: 2, hp: 2, cost: 1, tribe: 'beast' },
    { key: 'u_guard', name: '卫士', atk: 1, hp: 4, cost: 1, tribe: 'human' },
    { key: 'u_mage', name: '法师', atk: 3, hp: 2, cost: 2, tribe: 'human' },
    { key: 'u_knight', name: '骑士', atk: 2, hp: 5, cost: 3, tribe: 'human' },
    { key: 'u_dragon', name: '巨龙', atk: 6, hp: 6, cost: 5, tribe: 'dragon' },
];
const DEFS = {};
for (const u of UNITS)
    DEFS[u.key] = { key: u.key, name: u.name, kind: 'unit' };
function spawnUnit(g, p, def, star = 1) {
    const id = g.counters.nextId++;
    const mult = star === 1 ? 1 : star === 2 ? 2 : 4; // 2★ doubles, 3★ quadruples
    const used = inArea(g, p, 'board').map((e) => Number(e.data.pos ?? 0));
    let pos = 0;
    while (used.includes(pos))
        pos++;
    g.entities.set(id, { id, def: def.key, name: def.name, owner: p, area: 'board', stats: { atk: def.atk * mult, maxHp: def.hp * mult }, tags: new Set(), data: { kind: 'unit', tribe: def.tribe ?? 'beast', star, pos }, damage: 0 });
    area(g, p, 'board').items.push(id);
    return id;
}
/** Merge rule: 3 identical units at the same star upgrade into 1 unit at star+1 (2★×2, 3★×4). */
function tryMerge(g, p, key, _tribe, atk, hp) {
    for (let star = 1; star <= 2; star++) {
        const same = inArea(g, p, 'board').filter((e) => String(e.def) === key && Number(e.data.star ?? 1) === star);
        if (same.length >= 3) {
            // remove three, spawn one at star+1
            for (const e of same.slice(0, 3)) {
                area(g, p, 'board').items = area(g, p, 'board').items.filter((x) => x !== e.id);
                g.entities.delete(e.id);
            }
            spawnUnit(g, p, { key, name: same[0].name, atk, hp }, star + 1);
            return;
        }
    }
}
/** Tribe synergy: 2+ of a tribe buffs all units of that tribe (+1/+1 per extra beyond 1). */
function applySynergy(g, p) {
    const board = inArea(g, p, 'board');
    const tribes = {};
    for (const e of board)
        tribes[String(e.data.tribe)] = (tribes[String(e.data.tribe)] ?? 0) + 1;
    for (const e of board) {
        const n = tribes[String(e.data.tribe)] ?? 0;
        e.data.synergy = n >= 2 ? n - 1 : 0;
    }
}
function refillShop(g) {
    const shop = g.shared.shop;
    shop.items = [];
    for (let i = 0; i < 5; i++) {
        const u = UNITS[randInt(g, UNITS.length)];
        const id = g.counters.nextId++;
        g.entities.set(id, { id, def: u.key, name: u.name, owner: 0, area: 'shop', stats: {}, tags: new Set(), data: { kind: 'unit', cost: u.cost, atk: u.atk, hp: u.hp, tribe: u.tribe }, damage: 0 });
        shop.items.push(id);
    }
}
function combat(g) {
    // Positioned auto-battler combat: each unit repeatedly attacks the NEAREST living enemy (by board
    // column). A round resolves by having all living units trade in initiative order; damage carries over.
    const living = (p) => inArea(g, p, 'board').filter((e) => (e.stats.maxHp ?? 0) - (e.damage ?? 0) > 0);
    const posOf = (e) => Number(e.data.pos ?? 0);
    let guard = 0;
    while (living(0).length > 0 && living(1).length > 0 && guard++ < 500) {
        for (const side of [0, 1]) {
            const me = living(side);
            const foes = living(1 - side);
            if (!me.length || !foes.length)
                break;
            for (const a of me.slice()) {
                if ((a.stats.maxHp ?? 0) - (a.damage ?? 0) <= 0)
                    continue; // died earlier this swing
                const curFoes = living(1 - side);
                if (!curFoes.length)
                    break;
                // target = nearest enemy by column distance
                let target = curFoes[0];
                let best = Math.abs(posOf(a) - posOf(target));
                for (const f of curFoes) {
                    const d = Math.abs(posOf(a) - posOf(f));
                    if (d < best) {
                        best = d;
                        target = f;
                    }
                }
                target.damage = (target.damage ?? 0) + (a.stats.atk ?? 1) + Number(a.data.synergy ?? 0);
            }
        }
    }
    const a0 = living(0).length, a1 = living(1).length;
    g.over = { winner: a0 === a1 ? 'draw' : (a0 > a1 ? 0 : 1) };
}
export const autochess = {
    id: 'autochess', title: '自走棋 Auto-battler', minSeats: 2, maxSeats: 2,
    create(seed, seats = 2) {
        const cards = {};
        for (const k of Object.keys(DEFS))
            cards[k] = DEFS[k];
        const g = buildGame({ seed, seats, cards: cards, areas: [{ id: 'deck' }, { id: 'hand' }, { id: 'board', limit: 7 }], shared: ['shop'], heroStats: () => ({}) });
        for (const p of g.players)
            p.resources.gold = { cur: 10, max: 10 };
        refillShop(g);
        g.flow.actor = 0;
        g.vars.phase = 0;
        g.vars.ready0 = 0;
        g.vars.ready1 = 0;
        g.vars.round = 1;
        g.vars.lives0 = 3;
        g.vars.lives1 = 3;
        g.vars.hp0 = 10;
        g.vars.hp1 = 10;
        g.vars.streak0 = 0;
        g.vars.streak1 = 0;
        return g;
    },
    view(g, viewer) {
        const seats = g.players.map((p) => {
            const board = inArea(g, p.id, 'board');
            return {
                seat: p.id, name: p.name, alive: true,
                status: [`金币 ${p.resources.gold?.cur ?? 0}`, `HP ${g.vars['hp' + p.id] ?? 10}`, `连胜 ${g.vars['streak' + p.id] ?? 0}`], handCount: 0, hand: [],
                zones: { 战场: board.map((e) => ({ uid: e.id, name: `${e.name} ${e.stats.atk}/${(e.stats.maxHp ?? 0) - (e.damage ?? 0)}` })) },
            };
        });
        const shop = g.shared.shop.items.map((id) => { const e = entity(g, id); return { uid: id, name: `${e.name} (${e.data.atk}/${e.data.hp})`, note: `${e.data.cost}金` }; });
        const isTurn = viewer !== null && (g.vars.phase ?? 0) === 0 && (g.vars[`ready${viewer}`] ?? 0) === 0 && !g.over;
        return {
            game: 'autochess', title: '自走棋', you: viewer ?? -1, seats, table: shop,
            chips: [(g.vars.phase ?? 0) === 0 ? '准备阶段' : '结束', `第 ${g.vars.round ?? 1} 回合`],
            turn: { actor: g.flow.actor ?? null, step: (g.vars.phase ?? 0) === 0 ? '准备' : '结束', round: g.vars.round ?? 1 },
            prompt: isTurn ? { yours: true, text: '买棋子 / 准备好', actions: [{ type: 'refresh', label: '刷新商店' }, { type: 'ready', label: '准备好' }] } : null,
            over: g.over ? { winner: g.over.winner, text: g.over.winner === 'draw' ? '平局' : `${g.players[g.over.winner]?.name} 胜` } : null,
        };
    },
    intent(g, msg, seat) {
        if (g.over)
            return 'game over';
        if ((g.vars.phase ?? 0) !== 0)
            return 'combat resolved';
        if (msg.type === 'buy') {
            const id = Number(msg.uid);
            const shop = g.shared.shop;
            if (!shop.items.includes(id))
                return 'not in shop';
            const e = entity(g, id);
            const cost = Number(e.data.cost);
            const gold = g.players[seat].resources.gold;
            if (gold.cur < cost)
                return 'not enough gold';
            gold.cur -= cost;
            shop.items = shop.items.filter((x) => x !== id);
            spawnUnit(g, seat, { key: String(e.def), name: e.name, atk: Number(e.data.atk), hp: Number(e.data.hp), tribe: String(e.data.tribe ?? 'beast') });
            tryMerge(g, seat, String(e.def), String(e.data.tribe ?? 'beast'), Number(e.data.atk), Number(e.data.hp));
            applySynergy(g, seat);
            return undefined;
        }
        if (msg.type === 'place') {
            const id = Number(msg.uid);
            const pos = Number(msg.pos);
            const e = g.entities.get(id);
            if (!e || e.owner !== seat || e.area !== 'board')
                return 'not your unit';
            e.data.pos = pos;
            return undefined;
        }
        if (msg.type === 'refresh') {
            if (g.players[seat].resources.gold.cur < 1)
                return 'need 1 gold';
            g.players[seat].resources.gold.cur -= 1;
            refillShop(g);
            return undefined;
        }
        if (msg.type === 'ready') {
            g.vars[`ready${seat}`] = 1;
            if ((g.vars.ready0 ?? 0) && (g.vars.ready1 ?? 0)) {
                g.vars.phase = 1;
                combat(g);
                const w = g.over.winner;
                // winner deals damage = surviving units to the loser's shared HP/life pool (auto-battler model)
                const survivors = (side) => inArea(g, side, 'board').filter((e) => (e.stats.maxHp ?? 0) - (e.damage ?? 0) > 0).length;
                let winner = -1;
                if (w === 0)
                    winner = 0;
                else if (w === 1)
                    winner = 1;
                if (winner >= 0) {
                    const loser = 1 - winner;
                    const dmg = Math.max(1, survivors(winner)); // ≥1 chip of HP damage
                    g.vars[`hp${loser}`] = (g.vars[`hp${loser}`] ?? g.vars[`lives${loser}`] ?? 3) - dmg;
                    // streaks: winner +1, loser reset
                    g.vars[`streak${winner}`] = (g.vars[`streak${winner}`] ?? 0) + 1;
                    g.vars[`streak${loser}`] = 0;
                }
                // eliminate when the shared HP pool hits 0
                g.over = undefined;
                if ((g.vars.hp0 ?? 0) <= 0 || (g.vars.hp1 ?? 0) <= 0) {
                    const d0 = (g.vars.hp0 ?? 0) <= 0, d1 = (g.vars.hp1 ?? 0) <= 0;
                    g.over = { winner: d0 && d1 ? 'draw' : (d0 ? 1 : 0) };
                }
                else {
                    // next round: clear board damage, pay INCOME = base5 + interest(floor(gold/10)) + streak bonus
                    g.vars.round = (g.vars.round ?? 1) + 1;
                    for (const p of g.players) {
                        for (const e of inArea(g, p.id, 'board'))
                            e.damage = 0;
                        const gold = p.resources.gold.cur;
                        const interest = Math.min(5, Math.floor(gold / 10)); // interest = gold/10, capped 5
                        const streak = g.vars[`streak${p.id}`] ?? 0;
                        const streakBonus = streak >= 3 ? 3 : streak >= 2 ? 2 : 0; // win/loss streak bonus (2+ → 2, 3+ → 3)
                        p.resources.gold.cur = Math.min(99, gold + 5 + interest + streakBonus);
                    }
                    refillShop(g);
                    g.vars.phase = 0;
                    g.vars.ready0 = 0;
                    g.vars.ready1 = 0;
                }
            }
            return undefined;
        }
        return 'unknown';
    },
};
registerGame(autochess);
//# sourceMappingURL=autochess.js.map