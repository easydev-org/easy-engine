import { registerEffectHandler, onPromptClosed, allTriggerEntities, drainTriggers, entity, resolveTarget, healthOf, isLethal, handleDeaths, commitDeath, lethalEntities, enterDying, } from './resolution.js';
/** Bump the damage counter without emitting (used by the handlers below). */
function rawDamage(state, id, amount) {
    const e = entity(state, id);
    if (!e)
        return;
    e.damage = (e.damage ?? 0) + amount;
}
function rawHeal(state, id, amount) {
    const e = entity(state, id);
    if (!e)
        return;
    e.damage = Math.max(0, (e.damage ?? 0) - amount);
}
/** Run replacement effects for `damage`/`heal`, returning the (possibly rewritten) amount. */
function applyReplacements(state, kind, targetId, amount, source) {
    for (const src of allTriggerEntities(state)) {
        for (const r of src.replacements ?? []) {
            if (r.on !== kind)
                continue;
            const ev = { type: kind, target: targetId, amount, ...(source !== undefined ? { source } : {}) };
            if (!r.when(state, ev, src))
                continue;
            const rv = r.replace(state, ev, src);
            if (typeof rv === 'number')
                amount = rv;
            if (amount <= 0)
                return 0;
        }
    }
    return amount;
}
/** The combat library's effect handlers. Register them once by importing this module. */
const damageHandler = (state, eff, ctx, out) => {
    if (eff.kind !== 'damage')
        return out;
    const t = resolveTarget(state, eff.target);
    if (!t)
        return out;
    const amount = applyReplacements(state, 'damage', t.id, eff.amount, eff.source);
    if (amount <= 0)
        return out; // fully prevented
    rawDamage(state, t.id, amount);
    const ev = { type: 'damage', target: t.id, amount, ...(eff.source !== undefined ? { source: eff.source } : {}) };
    out.push(ev);
    drainTriggers(state, ev, ctx, out);
    handleDeaths(state, ctx, out);
    return out;
};
const healHandler = (state, eff, ctx, out) => {
    if (eff.kind !== 'heal')
        return out;
    const t = resolveTarget(state, eff.target);
    if (!t)
        return out;
    const amount = applyReplacements(state, 'heal', t.id, eff.amount, eff.source);
    if (amount <= 0)
        return out;
    rawHeal(state, t.id, amount);
    const ev = { type: 'heal', target: t.id, amount, ...(eff.source !== undefined ? { source: eff.source } : {}) };
    out.push(ev);
    drainTriggers(state, ev, ctx, out);
    return out;
};
const destroyHandler = (state, eff, ctx, out) => {
    if (eff.kind !== 'destroy')
        return out;
    const e = entity(state, eff.id);
    if (!e)
        return out;
    e.damage = healthOf(state, e) + 999; // lethal
    handleDeaths(state, ctx, out);
    return out;
};
const sbaHandler = (state, _eff, ctx, out) => {
    handleDeaths(state, ctx, out);
    return out;
};
/** Register the combat library. Idempotent; call on import (done at the bottom) or from a ruleset. */
export function installCombat() {
    registerEffectHandler('damage', damageHandler);
    registerEffectHandler('heal', healHandler);
    registerEffectHandler('destroy', destroyHandler);
    registerEffectHandler('sba', sbaHandler);
    // when a prompt (e.g. 濒死求桃) closes, resolve the dying state / run SBA — combat's job, not core's
    onPromptClosed((state, out) => {
        if (state.dying) {
            const d = state.dying;
            state.dying = null;
            const e = entity(state, d.entity);
            if (e && isLethal(state, e))
                commitDeath(state, e, { depth: 0 }, out);
            handleDeaths(state, { depth: 0 }, out);
        }
    });
}
// Auto-install when this module is imported (so `import './combat.js'` is enough).
installCombat();
// re-exports so a ruleset can use the death helpers directly if it wants custom combat
export { handleDeaths, commitDeath, isLethal, lethalEntities, enterDying };
//# sourceMappingURL=combat.js.map