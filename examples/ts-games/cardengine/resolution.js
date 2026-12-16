import { entity, area, resolveTarget, resource, entityResource } from './state.js';
import { advanceFlow } from './flow.js';
// ---------------------------------------------------------------------------------------------------
// Layered stats
// ---------------------------------------------------------------------------------------------------
/** Add a permanent modifier (a buff/debuff that persists with no source). */
export function addMod(e, key, amount) {
    e.mods = e.mods ?? {};
    e.mods[key] = (e.mods[key] ?? 0) + amount;
}
function auraApplies(state, src, target, scope) {
    if (typeof scope === 'function')
        return scope(state, src, target); // custom predicate: any rule
    switch (scope) {
        case 'self': return src.id === target.id;
        case 'allMinions': return target.data.kind === 'minion' && target.area === 'board';
        case 'friendlyMinions': return target.data.kind === 'minion' && target.area === 'board' && target.owner === src.owner;
        case 'enemyMinions': return target.data.kind === 'minion' && target.area === 'board' && target.owner !== src.owner;
        case 'friendlyCharacters': return target.owner === src.owner && target.area === 'board';
    }
}
/** Sum of all live auras in play that affect `target` for `stat`. */
/** Collect every applicable aura for (target,key) as (source, index, aura), then sort deterministically. */
function applicableAuras(state, target, key) {
    const out = [];
    for (const src of state.entities.values()) {
        if (!src.auras || src.auras.length === 0)
            continue;
        if (!isActive(state, src))
            continue;
        // liveness check WITHOUT aura recursion: raw base hp − damage
        if (((src.stats.maxHp ?? src.stats.hp ?? 1) - (src.damage ?? 0)) <= 0)
            continue;
        for (let i = 0; i < src.auras.length; i++) {
            const a = src.auras[i];
            if (a.stat === key && auraApplies(state, src, target, a.scope))
                out.push({ a, sid: src.id, idx: i });
        }
    }
    out.sort((x, y) => ((x.a.layer ?? 0) - (y.a.layer ?? 0)) ||
        ((x.a.order ?? 0) - (y.a.order ?? 0)) ||
        (x.sid - y.sid) ||
        (x.idx - y.idx));
    return out;
}
/** Fold applicable auras over a starting value in layered order (set/mul/min/max/add). */
export function applyAuras(state, target, key, base) {
    let v = base;
    for (const { a } of applicableAuras(state, target, key)) {
        switch (a.op ?? 'add') {
            case 'set':
                v = a.amount;
                break;
            case 'mul':
                v = v * a.amount;
                break;
            case 'min':
                v = Math.min(v, a.amount);
                break;
            case 'max':
                v = Math.max(v, a.amount);
                break;
            default:
                v = v + a.amount;
                break;
        }
    }
    return v;
}
/** Backwards-compatible helper: the additive contribution of all 'add'-op auras (ignores set/mul/min/max,
 *  which are meaningless summed). Equal to applyAuras(state,target,key,0) when only adds exist. */
export function auraBonus(state, target, key) {
    let sum = 0;
    for (const { a } of applicableAuras(state, target, key))
        if ((a.op ?? 'add') === 'add')
            sum += a.amount;
    return sum;
}
/** Effective value of a stat (layered: base + permanent mods + auras [− damage for hp]). */
function statDef(state, key) {
    return state.statDefs.find((d) => d.id === key);
}
export function stat(state, e, key) {
    const def = statDef(state, key);
    // a value stat derived from a capacity (e.g. hp = maxHp − damage): compute via its capacity
    if (def?.capOf)
        return stat(state, e, def.capOf) - (e.damage ?? 0);
    // a capacity stat (maxHp, maxDurability, …): base defaults to the paired value stat if present.
    // permanent mods are folded into the base BEFORE auras; auras then apply in layered order.
    const base = (e.stats[key] ?? def?.default ?? 0) + (e.mods?.[key] ?? 0);
    return applyAuras(state, e, key, base);
}
/** The stat id that plays a given role for this game (health/attack/cost), or undefined. */
export function statByRole(state, role) {
    return state.statDefs.find((d) => d.role === role)?.id;
}
/** Effective health (for death checks) — the stat with role 'health'. */
export function healthOf(state, e) {
    const h = statByRole(state, 'health');
    return h ? stat(state, e, h) : (e.stats.hp ?? 0) - (e.damage ?? 0);
}
// ---------------------------------------------------------------------------------------------------
// The pipeline. `resolve` applies an effect, emits events, drains triggers depth-first, then runs SBA.
// ---------------------------------------------------------------------------------------------------
const MAX_DEPTH = 32;
const effectHandlers = new Map();
const promptClosedHooks = [];
/** Combat (or any library) registers how to resolve a paused dying state when a prompt closes. */
export function onPromptClosed(h) { promptClosedHooks.push(h); }
function runPromptClosedHooks(state, out) { for (const h of promptClosedHooks)
    h(state, out); }
export function registerEffectHandler(kind, h) { effectHandlers.set(kind, h); }
export function hasEffectHandler(kind) { return effectHandlers.has(kind); }
/** Low-level mutations that do NOT emit events (used by the pipeline itself). */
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
/** Collect triggers/replacements from live entities in a deterministic order. */
export function allTriggerEntities(state) {
    const live = [...state.entities.values()].filter((e) => isActive(state, e) && healthOf(state, e) > 0);
    live.sort((a, b) => a.id - b.id);
    return live;
}
/**
 * Apply a single effect through the full pipeline: replacement → raw mutation → triggered resolution
 * (depth-first) → state-based actions (deaths). Returns the events that were emitted (for logging/tests).
 */
export function resolveEffect(state, eff, ctx = { depth: 0 }, out = []) {
    if (ctx.depth > MAX_DEPTH)
        return out; // safety: runaway insertion chains stop here
    // a registered library handler (e.g. combat's damage/heal) owns this effect kind
    const h = effectHandlers.get(eff.kind);
    if (h)
        return h(state, eff, ctx, out);
    return plainApply(state, eff, ctx, out);
}
/** Effects that don't need the damage/heal replacement pipeline. */
function plainApply(state, eff, ctx, out) {
    // delegate to the basic effect applier in effects.ts via a dynamic import-free call is circular;
    // instead we re-implement the trivial ones here and let effects.ts call back for damage/heal.
    switch (eff.kind) {
        case 'move': {
            applyMove(state, eff.id, eff.to, eff.at);
            return out;
        }
        case 'setStat': {
            const e = entity(state, eff.id);
            if (e) {
                e.stats[eff.stat] = eff.value;
            }
            return out;
        }
        case 'addStat': {
            const e = entity(state, eff.id);
            if (e)
                addMod(e, eff.stat, eff.amount);
            return out;
        }
        case 'gainEntityResource': {
            const e = entity(state, eff.id);
            if (e) {
                const r = entityResource(e, eff.key);
                r.max += eff.n;
                r.cur = r.max;
            }
            return out;
        }
        case 'setEntityResource': {
            const e = entity(state, eff.id);
            if (e) {
                const r = entityResource(e, eff.key);
                if (eff.max !== undefined)
                    r.max = eff.max;
                if (eff.cur !== undefined)
                    r.cur = eff.cur;
            }
            return out;
        }
        case 'spendEntityResource': {
            const e = entity(state, eff.id);
            if (e) {
                const r = entityResource(e, eff.key);
                r.cur = Math.max(0, r.cur - eff.n);
            }
            return out;
        }
        case 'addTag': {
            const e = entity(state, eff.id);
            if (e)
                e.tags.add(eff.tag);
            return out;
        }
        case 'removeTag': {
            const e = entity(state, eff.id);
            if (e)
                e.tags.delete(eff.tag);
            return out;
        }
        case 'addVar': {
            const cur = eff.player !== undefined ? (state.players[eff.player].vars[eff.key] ?? 0) : (state.vars[eff.key] ?? 0);
            const next = cur + eff.amount;
            if (eff.player !== undefined)
                state.players[eff.player].vars[eff.key] = next;
            else
                state.vars[eff.key] = next;
            const ev = { type: 'varChange', key: eff.key, value: next, delta: eff.amount, ...(eff.player !== undefined ? { player: eff.player } : {}) };
            out.push(ev);
            drainTriggers(state, ev, ctx, out);
            return out;
        }
        case 'setVar': {
            const cur = eff.player !== undefined ? (state.players[eff.player].vars[eff.key] ?? 0) : (state.vars[eff.key] ?? 0);
            if (eff.player !== undefined)
                state.players[eff.player].vars[eff.key] = eff.value;
            else
                state.vars[eff.key] = eff.value;
            const ev = { type: 'varChange', key: eff.key, value: eff.value, delta: eff.value - cur, ...(eff.player !== undefined ? { player: eff.player } : {}) };
            out.push(ev);
            drainTriggers(state, ev, ctx, out);
            return out;
        }
        case 'advanceFlow': {
            advanceFlow(state);
            return out;
        }
        case 'setPhase': {
            state.turn.phase = eff.phase;
            const ev = { type: 'phaseStart', player: state.turn.active, phase: eff.phase };
            out.push(ev);
            drainTriggers(state, ev, ctx, out);
            return out;
        }
        case 'nextPhase': {
            const idx = state.phases.indexOf(state.turn.phase);
            const next = state.phases[(idx + 1) % Math.max(1, state.phases.length)];
            state.turn.phase = next;
            const ev = { type: 'phaseStart', player: state.turn.active, phase: next };
            out.push(ev);
            drainTriggers(state, ev, ctx, out);
            return out;
        }
        case 'openPrompt': {
            state.prompt = { player: eff.player, reason: eff.reason, ...(eff.allow ? { allow: eff.allow } : {}), ...(eff.onPass ? { onPass: eff.onPass } : {}) };
            return out;
        }
        case 'queuePrompt': {
            const pr = { player: eff.player, reason: eff.reason, ...(eff.allow ? { allow: eff.allow } : {}), ...(eff.onPass ? { onPass: eff.onPass } : {}) };
            if (state.prompt)
                state.promptQueue.push(pr);
            else
                state.prompt = pr;
            return out;
        }
        case 'pushStack': {
            state.stack.push({ id: state.nextStackId++, label: eff.label, effects: eff.effects, ...(eff.source !== undefined ? { source: eff.source } : {}), ...(eff.controller !== undefined ? { controller: eff.controller } : {}) });
            return out;
        }
        case 'counterStack': {
            const i = state.stack.findIndex((it) => it.id === eff.id);
            if (i >= 0)
                state.stack.splice(i, 1);
            return out;
        }
        case 'resolveStack': {
            // LIFO: pop the TOP (last) and resolve its effects; those may push more (they resolve first).
            let guard = 0;
            while (state.stack.length > 0 && !state.prompt && guard++ < 10000) {
                const item = state.stack.pop();
                for (const e of item.effects)
                    resolveEffect(state, e, { depth: ctx.depth + 1 }, out);
            }
            return out;
        }
        case 'raise': {
            const ev = { type: 'custom', name: eff.name, ...(eff.data ? { data: eff.data } : {}) };
            out.push(ev);
            drainTriggers(state, ev, ctx, out);
            return out;
        }
        case 'enterDying': {
            const e = entity(state, eff.entity);
            if (e)
                enterDying(state, e, eff.order ?? state.seatOrder, eff.allow ?? ['rescue']);
            return out;
        }
        case 'gainResource': {
            const r = resource(state, eff.player, eff.key);
            r.max += eff.n;
            r.cur = r.max;
            return out;
        }
        case 'setResource': {
            const r = resource(state, eff.player, eff.key);
            if (eff.max !== undefined)
                r.max = eff.max;
            if (eff.cur !== undefined)
                r.cur = eff.cur;
            return out;
        }
        case 'spendResource': {
            const r = resource(state, eff.player, eff.key);
            r.cur = Math.max(0, r.cur - eff.n);
            return out;
        }
        case 'draw': {
            drawCards(state, eff.player, eff.n);
            return out;
        }
        case 'summon': {
            summon(state, eff.player, eff.def, eff.area ?? 'board', ctx, out);
            return out;
        }
        default: return out;
    }
}
export function applyMove(state, id, to, at) {
    const e = entity(state, id);
    if (!e)
        return;
    const p = state.players[e.owner];
    // source area may be per-player or global
    const from = state.shared[e.area] ?? p.areas[e.area];
    if (from)
        from.items = from.items.filter((x) => x !== id);
    // destination may be a global shared area
    const dest = state.shared[to] ?? p.areas[to];
    if (!dest)
        return;
    if (at === 'top')
        dest.items.unshift(id);
    else
        dest.items.push(id);
    e.area = to;
}
function drawCards(state, p, n) {
    const pl = state.players[p];
    const deck = pl.areas.deck;
    const hand = pl.areas.hand;
    for (let i = 0; i < n; i++) {
        if (deck.items.length === 0)
            break;
        if (hand.limit !== undefined && hand.items.length >= hand.limit)
            break;
        const id = deck.items.shift();
        hand.items.push(id);
        const e = entity(state, id);
        if (e)
            e.area = 'hand';
    }
}
function summon(state, p, def, to, ctx, out) {
    const d = state.cards[def];
    if (!d)
        return;
    const dest = state.shared[to] ?? state.players[p].areas[to];
    if (!dest)
        return;
    if (dest.limit !== undefined && dest.items.length >= dest.limit)
        return;
    const t = { id: state.counters.nextSummonSeq++, def, name: d.name, owner: p, area: to, stats: { ...(d.stats ?? {}) }, tags: new Set(), data: { kind: d.kind, ...(d.data ?? {}) } };
    state.entities.set(t.id, t);
    dest.items.push(t.id);
    const ev = { type: 'summon', target: t.id, player: p };
    out.push(ev);
    drainTriggers(state, ev, ctx, out);
}
/** Run all triggers matching an event, in deterministic id order, depth-first (insert resolution). */
export function drainTriggers(state, ev, ctx, out, alsoSource) {
    const live = allTriggerEntities(state);
    if (alsoSource)
        live.push(alsoSource); // the just-died entity still gets its own death triggers
    for (const src of live) {
        if (!src.triggers)
            continue;
        const dyingSelf = alsoSource && src.id === alsoSource.id;
        if (!dyingSelf && (!isActive(state, src) || healthOf(state, src) <= 0))
            continue;
        for (const tr of src.triggers) {
            const evKey = ev.type === 'custom' ? ev.name : ev.type;
            if (tr.on !== evKey)
                continue;
            if (tr.when && !tr.when(state, ev, src))
                continue;
            const effects = tr.run(state, ev, src);
            for (const eff of effects)
                resolveEffect(state, eff, { depth: ctx.depth + 1 }, out);
        }
    }
}
/** Areas that participate in death (AreaDef.inPlay) — data, not a hardcoded list. */
export function inPlayAreas(state) {
    return state.areaDefs.filter((d) => d.inPlay).map((d) => d.id);
}
/** Is an entity ACTIVE — i.e. in an in-play area (its auras/triggers/interceptors are live)? */
export function isActive(state, e) {
    return inPlayAreas(state).includes(e.area);
}
/** Is this entity lethal (in an in-play area at <=0 effective health)? */
export function isLethal(state, e) {
    return inPlayAreas(state).includes(e.area) && healthOf(state, e) <= 0;
}
/** All entities that are lethal, in deterministic id order, EXCLUDING one already dying. */
export function lethalEntities(state) {
    return [...state.entities.values()]
        .filter((e) => isLethal(state, e) && !(state.dying && state.dying.entity === e.id))
        .sort((a, b) => a.id - b.id);
}
/** Actually kill an entity: move it to the graveyard and fire its death triggers. */
export function commitDeath(state, e, ctx, out) {
    applyMove(state, e.id, 'graveyard');
    const ev = { type: 'death', target: e.id };
    out.push(ev);
    // death triggers fire from the entity that just died (it has left play, so include it explicitly)
    drainTriggers(state, ev, { depth: ctx.depth + 1 }, out, e);
}
/**
 * State-based death handling. For each lethal entity, first give every live entity's DEATH INTERCEPTORS
 * a chance to substitute the death (e.g. a field effect puts a lethal player into a 'dying' state and
 * opens a rescue prompt). If an interceptor returns effects, those run INSTEAD of dying; otherwise the
 * entity is killed immediately. This keeps rescue a RULESET effect, not an engine flag.
 */
export function handleDeaths(state, ctx, out) {
    let guard = 0;
    while (guard++ < MAX_DEPTH) {
        if (state.prompt || state.dying)
            return; // paused mid-rescue
        const dead = lethalEntities(state);
        if (dead.length === 0)
            return;
        const e = dead[0];
        // ask interceptors (deterministic order); the first that reacts substitutes the death
        const subs = collectInterceptions(state, e);
        if (subs.length > 0) {
            for (const eff of subs)
                resolveEffect(state, eff, { depth: ctx.depth + 1 }, out);
            if (state.prompt || state.dying)
                return; // rescue opened — pause
            continue; // interceptor didn't save it; loop will re-check (it may still be lethal)
        }
        commitDeath(state, e, ctx, out);
    }
}
/** Gather death-interception effects for a lethal victim from all live entities. */
export function collectInterceptions(state, victim) {
    const out = [];
    const live = [...state.entities.values()].filter((e) => e.interceptors && e.interceptors.length).sort((a, b) => a.id - b.id);
    for (const src of live) {
        // an interceptor only works while it is ACTIVE (in an in-play area) and not itself dead.
        // a field effect in a shared in-play area qualifies; one in the graveyard does not.
        if (!isActive(state, src))
            continue;
        if (healthOf(state, src) <= 0)
            continue;
        for (const ic of src.interceptors ?? []) {
            if (!ic.when(state, victim, src))
                continue;
            const effs = ic.intercept(state, victim, src);
            if (effs && effs.length)
                out.push(...effs);
        }
    }
    return out;
}
/** Begin the rescue sequence: mark `e` dying and queue a save-ask for every seat (in seat order). */
export function enterDying(state, e, order, allow) {
    state.dying = { entity: e.id };
    if (!isLethal(state, e) || order.length === 0)
        return; // nothing to ask — it will just die
    state.promptQueue = order.map((p) => ({ player: p, reason: `濒死求桃: save ${e.name}`, allow, dyingOf: e.id }));
    state.prompt = state.promptQueue.shift();
}
/**
 * Close the current window and advance: open the next queued window, or (when none remain) resolve a
 * pending dying state, then continue the paused continuation (pending). Returns emitted events.
 */
export function closePrompt(state) {
    const out = [];
    state.prompt = undefined;
    // advance through queued windows; skip dying-rescue asks for an entity already saved/dead
    while (state.promptQueue.length > 0) {
        const next = state.promptQueue.shift();
        if (next.dyingOf !== undefined) {
            const de = entity(state, next.dyingOf);
            if (!de || !isLethal(state, de))
                continue;
        }
        state.prompt = next;
        return out;
    }
    // no queued windows: let registered libraries (e.g. combat) resolve a paused dying state / run SBA
    runPromptClosedHooks(state, out);
    if (state.prompt)
        return out; // another rescue opened
    out.push(...drainPending(state));
    return out;
}
/** Resolve any effects left in state.pending (the paused continuation). Stops again if a prompt opens. */
export function drainPending(state) {
    const out = [];
    let guard = 0;
    while (state.pending.length > 0 && !state.prompt && guard++ < 10000) {
        const eff = state.pending.shift();
        resolveEffect(state, eff, { depth: 0 }, out);
    }
    return out;
}
/** The prompted player responds with an action; the window closes and pending resolution continues. */
export function isPromptOpen(state) { return !!state.prompt; }
/** Camel: is the entity currently dead (effective hp <= 0)? */
export function isDead(state, e) { return e.area !== 'hero' && healthOf(state, e) <= 0; }
export { area, entity, resolveTarget };
//# sourceMappingURL=resolution.js.map