// ---- deterministic PRNG (mulberry32) ----
export function nextRng(state) {
    let t = (state.rng += 0x6d2b79f5) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
export function randInt(state, n) { return Math.floor(nextRng(state) * n); }
// ---- ids (allocated from state.counters so they are part of the snapshot, not module-global) ----
export function allocId(state) { return state.counters.nextId++; }
export function allocSummonId(state) { return state.counters.nextSummonSeq++; }
// ---- construction ----
/** Is `id` a global (shared) area in this game? */
export function isSharedArea(state, id) {
    return !!state.areaDefs.find((d) => d.id === id)?.shared;
}
export function makeArea(id, defs) {
    const def = defs.find((z) => z.id === id);
    return { id, items: [], ...(def?.limit !== undefined ? { limit: def.limit } : {}) };
}
export function createEntity(state, args) {
    return {
        id: allocId(state),
        def: args.def,
        name: args.name,
        owner: args.owner,
        area: args.area,
        stats: { ...(args.stats ?? {}) },
        tags: new Set(args.tags ?? []),
        data: { ...(args.data ?? {}) },
    };
}
/** Build a fresh game: players with heroes, deck areas populated from card keys (shuffled). */
export function newGame(opts, seed = 1) {
    const state = {
        version: 1,
        counters: { nextId: 1, nextSummonSeq: 2_000_000 },
        players: [],
        entities: new Map(),
        cards: opts.cards,
        areaDefs: opts.areas,
        shared: {},
        vars: { ...(opts.vars ?? {}) },
        statDefs: opts.statDefs,
        phases: opts.phases && opts.phases.length ? opts.phases : ['main'],
        flow: { steps: opts.phases && opts.phases.length ? [...opts.phases] : ['main'], step: 0, actor: 0, queue: opts.players.map((_, i) => i), round: 1 },
        turn: { active: 0, number: 1, phase: (opts.phases && opts.phases[0]) || 'main' },
        log: [],
        pending: [],
        stack: [],
        nextStackId: 1,
        promptQueue: [],
        dying: null,
        seatOrder: opts.seatOrder ?? opts.players.map((_, i) => i),
        rng: seed >>> 0,
    };
    // create global shared areas once (not per player)
    for (const a of opts.areas)
        if (a.shared)
            state.shared[a.id] = makeArea(a.id, opts.areas);
    opts.players.forEach((pcfg, idx) => {
        const id = idx;
        const hero = createEntity(state, { name: pcfg.heroName, owner: id, area: 'hero', stats: { ...pcfg.heroStats }, data: { kind: 'hero' } });
        hero.damage = 0;
        state.entities.set(hero.id, hero);
        const areas = {};
        for (const a of opts.areas)
            if (!a.shared)
                areas[a.id] = makeArea(a.id, opts.areas);
        areas.hero.items.push(hero.id);
        state.players.push({ id, name: pcfg.name, hero: hero.id, resources: {}, areas, vars: {} });
        for (const key of pcfg.deck) {
            const def = opts.cards[key];
            if (!def)
                continue;
            const card = createEntity(state, {
                def: key, name: def.name, owner: id, area: 'deck',
                stats: { ...(def.stats ?? {}) },
                data: { kind: def.kind, ...(def.data ?? {}) },
            });
            card.damage = 0;
            state.entities.set(card.id, card);
            areas.deck.items.push(card.id);
        }
        shuffle(state, areas.deck.items);
    });
    return state;
}
export function shuffle(state, arr) {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = randInt(state, i + 1);
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
}
// ---- queries ----
export function entity(state, id) { return state.entities.get(id); }
export function hero(state, p) { return state.entities.get(state.players[p].hero); }
export function area(state, p, a) {
    const shared = state.shared[a];
    if (shared)
        return shared;
    return state.players[p].areas[a];
}
export function inArea(state, p, a) {
    return area(state, p, a).items.map((id) => state.entities.get(id)).filter(Boolean);
}
export function areaCount(state, p, a) { return area(state, p, a).items.length; }
/** Read (and lazily create) an entity's resource pool by key. */
export function entityResource(e, key) {
    const r = (e.resources ??= {});
    return (r[key] ??= { cur: 0, max: 0 });
}
/** Read (and lazily create) a player's resource pool by key. */
export function resource(state, p, key) {
    const pl = state.players[p];
    return (pl.resources[key] ??= { cur: 0, max: 0 });
}
/** Is the entity currently in the given area? (the core predicate capabilities are built on) */
export function isIn(e, a) { return !!e && e.area === a; }
/** Resolve a Target to the entity it points to (player target → that player's hero). */
export function resolveTarget(state, t) {
    if (!t || t.kind === 'none')
        return undefined;
    if (t.kind === 'entity')
        return state.entities.get(t.id);
    return hero(state, t.id);
}
/** Is there room in the area (respecting limit)? */
export function areaHasRoom(state, p, a) {
    const as = area(state, p, a);
    return as.limit === undefined || as.items.length < as.limit;
}
//# sourceMappingURL=state.js.map