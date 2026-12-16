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
    g.entities.set(id, { id, def: def.key, name: def.name, owner: p, area: 'board', stats: { atk: def.atk * mult, maxHp: def.hp * mult }, tags: new Set(), data: { kind: 'unit', tribe: def.tribe ?? 'beast', star }, damage: 0 });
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
    // deterministic: each alive unit trades in order until one side has none
    for (let round = 0; round < 100; round++) {
        const alive = (p) => inArea(g, p, 'board').filter((e) => (e.stats.hp ?? (e.stats.maxHp ?? 0)) - (e.damage ?? 0) > 0);
        if (alive(0).length === 0 || alive(1).length === 0)
            break;
        for (let side = 0; side < 2; side++) {
            const atk = alive(side);
            const foe = alive(1 - side);
            if (!atk.length || !foe.length)
                continue;
            const a = atk[0];
            const t = foe[0];
            t.damage = (t.damage ?? 0) + (a.stats.atk ?? 1) + Number(a.data.synergy ?? 0);
        }
    }
    const a0 = inArea(g, 0, 'board').filter((e) => (e.stats.maxHp ?? 0) - (e.damage ?? 0) > 0).length;
    const a1 = inArea(g, 1, 'board').filter((e) => (e.stats.maxHp ?? 0) - (e.damage ?? 0) > 0).length;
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
        return g;
    },
    view(g, viewer) {
        const seats = g.players.map((p) => {
            const board = inArea(g, p.id, 'board');
            return {
                seat: p.id, name: p.name, alive: true,
                status: [`金币 ${p.resources.gold?.cur ?? 0}`], handCount: 0, hand: [],
                zones: { 战场: board.map((e) => ({ uid: e.id, name: `${e.name} ${e.stats.atk}/${(e.stats.maxHp ?? 0) - (e.damage ?? 0)}` })) },
            };
        });
        const shop = g.shared.shop.items.map((id) => { const e = entity(g, id); return { uid: id, name: `${e.name} (${e.data.atk}/${e.data.hp})`, note: `${e.data.cost}金` }; });
        const isTurn = viewer !== null && (g.vars.phase ?? 0) === 0 && (g.vars[`ready${viewer}`] ?? 0) === 0 && !g.over;
        return {
            game: 'autochess', title: '自走棋', you: viewer ?? -1, seats, table: shop,
            chips: [(g.vars.phase ?? 0) === 0 ? '准备阶段' : '结束'],
            turn: { actor: g.flow.actor ?? null, step: (g.vars.phase ?? 0) === 0 ? '准备' : '结束', round: 1 },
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
            }
            return undefined;
        }
        return 'unknown';
    },
};
registerGame(autochess);
//# sourceMappingURL=autochess.js.map