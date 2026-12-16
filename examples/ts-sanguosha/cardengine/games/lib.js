import { newGame, inArea, area, entity, hero, resolveTarget, resource, randInt, shuffle as rngShuffle } from '../state.js';
import { resolveEffect } from '../resolution.js';
import { perform } from '../effects.js';
export const SUITS = ['♠', '♥', '♣', '♦'];
export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
/** Standard mp game: players each get a hero + 'hand'/'deck'/'discard' areas; optional shared areas. */
export function buildGame(opts) {
    const areas = [...(opts.areas ?? [
            { id: 'deck', order: 'top' }, { id: 'hand', order: 'end' }, { id: 'discard', order: 'end' },
        ])];
    if (!areas.find((a) => a.id === 'hero'))
        areas.push({ id: 'hero', inPlay: false });
    const shared = opts.shared ?? [];
    for (const s of shared)
        if (!areas.find((a) => a.id === s))
            areas.push({ id: s, shared: true, order: 'end' });
    const statDefs = opts.statDefs ?? [{ id: 'maxHp', kind: 'capacity', default: 1 }, { id: 'hp', capOf: 'maxHp', role: 'health' }];
    const players = Array.from({ length: opts.seats }, (_, i) => ({
        name: opts.seatNames?.[i] ?? `P${i + 1}`,
        heroName: `P${i + 1}`,
        heroStats: (opts.heroStats?.(i) ?? { maxHp: 30 }),
        deck: opts.deck?.(i) ?? [],
    }));
    const g = newGame({ cards: opts.cards, areas, statDefs, ...(opts.phases ? { phases: opts.phases } : {}), ...(opts.vars ? { vars: opts.vars } : {}), players, seatOrder: players.map((_, i) => i) }, opts.seed);
    return g;
}
/** Create a card entity in a player's deck area with suit/rank data. */
export function makeCard(g, owner, def, suit, rank) {
    const id = g.counters.nextId++;
    g.entities.set(id, {
        id, def: def.key, name: def.name, owner, area: 'deck',
        stats: { ...(def.stats ?? {}) }, tags: new Set(), data: { kind: def.kind, suit, rank, ...(def.data ?? {}) }, damage: 0,
    });
    area(g, owner, 'deck').items.push(id);
    return id;
}
/** Move the top `n` of a player's deck to hand (draw). */
export function draw(g, p, n) {
    const out = [];
    for (let i = 0; i < n; i++) {
        const deck = area(g, p, 'deck');
        const hand = area(g, p, 'hand');
        if (deck.items.length === 0)
            break;
        if (hand.limit !== undefined && hand.items.length >= hand.limit)
            break;
        const id = deck.items.shift();
        hand.items.push(id);
        const e = entity(g, id);
        if (e)
            e.area = 'hand';
        out.push(id);
    }
    return out;
}
export function shuffleIds(g, ids) { rngShuffle(g, ids); }
export { randInt };
export function cardView(e) {
    return { uid: e.id, name: e.name, kind: String(e.data.kind ?? ''), suit: String(e.data.suit ?? ''), rank: String(e.data.rank ?? ''), ...(e.data.note ? { note: String(e.data.note) } : {}) };
}
export function handOf(g, p) {
    return inArea(g, p, 'hand').map((e) => cardView(e));
}
export function seatView(g, viewer, p, status, zones) {
    const isYou = viewer === p;
    return {
        seat: p, name: g.players[p].name, alive: entity(g, hero(g, p).id).area === 'hero',
        status, handCount: inArea(g, p, 'hand').length, hand: isYou ? handOf(g, p) : [], ...(zones ? { zones } : {}),
    };
}
export function play(g, action) { return perform(g, action); }
export function effect(g, e) { return resolveEffect(g, e); }
export { resource, inArea, area, entity, hero, resolveTarget };
//# sourceMappingURL=lib.js.map