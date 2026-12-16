import { entity } from './state.js';
import { resolveEffect, healthOf } from './resolution.js';
export function applyEffect(state, eff) {
    resolveEffect(state, eff);
}
export function applyEffects(state, effects) {
    for (const eff of effects)
        resolveEffect(state, eff);
}
/** Entities at <=0 effective hp (non-hero, non-graveyard) die — used by callers that mutate hp directly. */
export function sweepDeaths(state) {
    for (const e of [...state.entities.values()]) {
        if (e.area === 'graveyard' || e.area === 'hero')
            continue;
        if (healthOf(state, e) <= 0) {
            const p = state.players[e.owner];
            const from = p.areas[e.area];
            if (from)
                from.items = from.items.filter((x) => x !== e.id);
            const gy = p.areas.graveyard;
            gy.items.push(e.id);
            e.area = 'graveyard';
        }
    }
}
const behaviours = new Map();
export function register(name, b) { behaviours.set(name, b); }
export function behaviour(name) { return behaviours.get(name); }
export function canPerform(state, action) {
    const actor = entity(state, action.actor);
    if (!actor)
        return false;
    if (actor.owner !== action.player)
        return false;
    if (state.turn.active !== action.player)
        return false;
    const b = behaviours.get(action.type);
    if (!b)
        return false;
    return b.can(state, actor, action) === true;
}
export function availableActions(state, actorId, player) {
    const actor = entity(state, actorId);
    if (!actor || actor.owner !== player || state.turn.active !== player)
        return [];
    const out = [];
    for (const [name, b] of behaviours)
        if (b.can(state, actor, { type: name, actor: actorId, player }) === true)
            out.push(name);
    return out;
}
/** Resolve an action: capability check, then run, then apply effects through the resolution pipeline. */
export function perform(state, action) {
    const actor = entity(state, action.actor);
    if (!actor)
        return { ok: false, reason: 'no such entity' };
    if (actor.owner !== action.player)
        return { ok: false, reason: 'not your entity' };
    if (state.turn.active !== action.player)
        return { ok: false, reason: 'not your turn' };
    const b = behaviours.get(action.type);
    if (!b)
        return { ok: false, reason: 'unknown action' };
    const can = b.can(state, actor, action);
    if (can !== true)
        return { ok: false, reason: can };
    const res = b.run(state, actor, action);
    if (res.ok)
        applyEffects(state, res.effects);
    return res;
}
export { entity, resolveEffect };
//# sourceMappingURL=effects.js.map