import { perform } from './effects.js';
const abilityRegistry = new Map();
/** Register a named ability factory. Entities stamped with `abilityKeys:[name]` rebuild via it. */
export function registerAbility(name, factory) { abilityRegistry.set(name, factory); }
export function hasAbility(name) { return abilityRegistry.has(name); }
/** Stamp an entity with one or more ability keys so its behaviour survives a snapshot. */
export function markAbility(e, ...keys) {
    e.abilityKeys = keys;
    return e;
}
function abilityKeysOf(e) { return e.abilityKeys; }
/** Bump when the serialized shape or ability semantics change; loaders reject/ migrate old saves. */
export const SNAPSHOT_SCHEMA_VERSION = 1;
function serArea(a) {
    return { id: a.id, items: [...a.items], ...(a.limit !== undefined ? { limit: a.limit } : {}) };
}
function mapAreas(src) {
    const out = {};
    for (const [k, a] of Object.entries(src))
        out[k] = serArea(a);
    return out;
}
// ---------------------------------------------------------------------------------------------------
// Snapshot / Restore
// ---------------------------------------------------------------------------------------------------
export function snapshot(state) {
    const entities = [];
    for (const e of state.entities.values()) {
        const keys = abilityKeysOf(e);
        entities.push({
            id: e.id, ...(e.def !== undefined ? { def: e.def } : {}), name: e.name, owner: e.owner, area: e.area,
            stats: { ...e.stats }, ...(e.resources ? { resources: JSON.parse(JSON.stringify(e.resources)) } : {}),
            tags: [...e.tags], data: { ...e.data },
            ...(e.mods ? { mods: { ...e.mods } } : {}), ...(e.damage !== undefined ? { damage: e.damage } : {}),
            ...(keys ? { abilityKeys: [...keys] } : {}),
        });
    }
    return {
        version: 1, kind: 'cardengine-snapshot', schemaVersion: SNAPSHOT_SCHEMA_VERSION,
        counters: { ...state.counters },
        players: state.players.map((p) => ({
            id: p.id, name: p.name, hero: p.hero, resources: JSON.parse(JSON.stringify(p.resources)),
            areas: mapAreas(p.areas), vars: { ...p.vars },
        })),
        entities, cards: state.cards, areaDefs: state.areaDefs,
        shared: mapAreas(state.shared),
        vars: { ...state.vars }, statDefs: state.statDefs, phases: [...state.phases], flow: JSON.parse(JSON.stringify(state.flow)),
        turn: { ...state.turn }, log: [...state.log], rng: state.rng,
        ...(state.over ? { over: state.over } : {}), ...(state.prompt ? { prompt: state.prompt } : {}),
        promptQueue: [...state.promptQueue], ...(state.dying !== undefined ? { dying: state.dying } : {}),
        seatOrder: [...state.seatOrder], pending: [...state.pending], stack: JSON.parse(JSON.stringify(state.stack)), nextStackId: state.nextStackId, ...(state.box !== undefined ? { box: JSON.parse(JSON.stringify(state.box)) } : {}),
    };
}
/** Rebuild a GameState from a snapshot. Throws if the save's schemaVersion is newer than we understand. */
export function restore(snap) {
    if (snap.schemaVersion > SNAPSHOT_SCHEMA_VERSION) {
        throw new Error(`snapshot schemaVersion ${snap.schemaVersion} > supported ${SNAPSHOT_SCHEMA_VERSION}`);
    }
    const entities = new Map();
    for (const se of snap.entities) {
        const e = {
            id: se.id, ...(se.def !== undefined ? { def: se.def } : {}), name: se.name, owner: se.owner, area: se.area,
            stats: { ...se.stats }, tags: new Set(se.tags), data: { ...se.data },
            ...(se.resources ? { resources: JSON.parse(JSON.stringify(se.resources)) } : {}),
            ...(se.mods ? { mods: { ...se.mods } } : {}), ...(se.damage !== undefined ? { damage: se.damage } : {}),
        };
        if (se.abilityKeys)
            e.abilityKeys = [...se.abilityKeys];
        entities.set(e.id, e);
    }
    const state = {
        version: 1, counters: { ...snap.counters },
        players: snap.players.map((p) => ({
            id: p.id, name: p.name, hero: p.hero, resources: JSON.parse(JSON.stringify(p.resources)),
            areas: mapAreas(p.areas),
            vars: { ...p.vars },
        })),
        entities, cards: snap.cards, areaDefs: snap.areaDefs,
        shared: mapAreas(snap.shared),
        vars: { ...snap.vars }, statDefs: snap.statDefs, phases: [...snap.phases],
        flow: snap.flow ?? { steps: snap.phases ?? ['main'], step: 0, actor: snap.turn?.active ?? 0, queue: snap.seatOrder ?? [], round: snap.turn?.number ?? 1 },
        turn: { ...snap.turn }, log: [...snap.log], rng: snap.rng,
        ...(snap.over ? { over: snap.over } : {}), ...(snap.prompt ? { prompt: snap.prompt } : {}),
        promptQueue: [...snap.promptQueue], ...(snap.dying !== undefined ? { dying: snap.dying } : {}),
        seatOrder: [...snap.seatOrder], pending: [...snap.pending], stack: JSON.parse(JSON.stringify(snap.stack ?? [])), nextStackId: snap.nextStackId ?? 1, ...(snap.box !== undefined ? { box: JSON.parse(JSON.stringify(snap.box)) } : {}),
    };
    // rebuild closures from the ability registry
    for (const e of entities.values()) {
        const keys = abilityKeysOf(e);
        if (!keys)
            continue;
        for (const key of keys) {
            const factory = abilityRegistry.get(key);
            if (!factory)
                continue; // unknown -> inert; ruleset must register before restoring
            const kit = factory(state, e);
            if (kit.auras)
                e.auras = kit.auras;
            if (kit.triggers)
                e.triggers = kit.triggers;
            if (kit.replacements)
                e.replacements = kit.replacements;
            if (kit.interceptors)
                e.interceptors = kit.interceptors;
        }
    }
    return state;
}
export function serialize(state) { return JSON.stringify(snapshot(state)); }
export function deserialize(json) { return restore(JSON.parse(json)); }
const replayFactories = new Map();
export function registerFactory(name, make) { replayFactories.set(name, make); }
export function newReplay(seed, factory, base) {
    return { kind: 'cardengine-replay', version: 1, seed, ...(factory ? { factory } : {}), ...(base ? { base } : {}), actions: [] };
}
/** Run a replay log from its base and return the reproduced state (deterministic). */
export function runReplay(log) {
    let state;
    if (log.base)
        state = restore(log.base);
    else if (log.factory) {
        const f = replayFactories.get(log.factory);
        if (!f)
            throw new Error(`unknown replay factory: ${log.factory}`);
        state = f();
    }
    else
        throw new Error('replay log has neither base nor factory');
    for (const { action } of log.actions)
        perform(state, action);
    return state;
}
/** Material equality of two states (for verifying replay/snapshot round-trips). */
export function statesEqual(a, b) {
    if (a.rng !== b.rng)
        return false;
    if (JSON.stringify(a.counters) !== JSON.stringify(b.counters))
        return false;
    if (JSON.stringify(a.turn) !== JSON.stringify(b.turn))
        return false;
    if (JSON.stringify(a.vars) !== JSON.stringify(b.vars))
        return false;
    if (JSON.stringify(a.over ?? null) !== JSON.stringify(b.over ?? null))
        return false;
    if (JSON.stringify(a.prompt ?? null) !== JSON.stringify(b.prompt ?? null))
        return false;
    if (JSON.stringify(a.pending) !== JSON.stringify(b.pending))
        return false;
    if (a.players.length !== b.players.length)
        return false;
    for (let i = 0; i < a.players.length; i++) {
        const pa = a.players[i], pb = b.players[i];
        if (pa.hero !== pb.hero)
            return false;
        if (JSON.stringify(pa.resources) !== JSON.stringify(pb.resources))
            return false;
        if (JSON.stringify(pa.vars) !== JSON.stringify(pb.vars))
            return false;
        for (const k of new Set([...Object.keys(pa.areas), ...Object.keys(pb.areas)])) {
            if (JSON.stringify(pa.areas[k]?.items ?? []) !== JSON.stringify(pb.areas[k]?.items ?? []))
                return false;
        }
    }
    if (a.entities.size !== b.entities.size)
        return false;
    for (const [id, ea] of a.entities) {
        const eb = b.entities.get(id);
        if (!eb)
            return false;
        if (ea.area !== eb.area || ea.owner !== eb.owner || ea.damage !== eb.damage)
            return false;
        if (JSON.stringify(ea.stats) !== JSON.stringify(eb.stats))
            return false;
        if (JSON.stringify([...ea.tags].sort()) !== JSON.stringify([...eb.tags].sort()))
            return false;
    }
    return true;
}
//# sourceMappingURL=persist.js.map