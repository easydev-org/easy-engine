# cardengine — the primitive model

> How **one engine + one model** hosts wildly different turn-based card games (Hearthstone-like,
> 三国杀, and others), and the exact list of primitives it is built from.

This document is the design contract. If a rule can be expressed with the primitives here, no engine
change is needed. If it cannot, the gap is listed in §7 (the honest "still baked in" list).

---

## 0a. The minimal core (what the ENGINE owns) vs libraries

The engine core is deliberately tiny — it knows only these, and nothing about "damage" or "turns":

| Core primitive | What it is |
|---|---|
| **stat** | an entity's numbers (hp/atk/…, resources, the damage counter) |
| **zone** | an entity's area (AreaState: ordered, limited, shared, in-play) |
| **move** | transfer an entity between zones |
| **raise** | emit a named event (built-in or custom) |
| **flow** | the game-flow state machine (steps/actor/queue) + a pluggable `canAct` predicate |

Everything else is an OPTIONAL **library** a game imports:

- `combat.ts` — `damage` / `heal` / `destroy` / death sweep (SBA). A game with no damage never imports it.
- `resources` — mana/energy/rage as keyed pools (built into `Player`/`Entity`).
- turn helpers, draw helpers, etc. — compositions of move/stat/raise/advanceFlow.

## 0. The model in four sentences

1. **State is** entities (each with exactly ONE `area` string + stats + free `data`) · areas · per-player
   **resources** and **vars** · global **vars**.
2. **Every change is** an `Effect` — a small serializable record — pushed through one deterministic
   resolution pipeline.
3. **Every "when / instead / can't" is** a reaction primitive attached to an entity: `Trigger`,
   `Replacement`, `DeathInterceptor`, or `Aura`.
4. **Every "what can be done" is** a behaviour **predicate** evaluated on demand — never a stored action
   list.

Everything below is an elaboration of these four sentences.

---

## 1. The primitive layers

```
            ┌──────────────────────────────────────────────────────────────┐
            │  DATA (declared by a ruleset, not engine logic)                │
            │  AreaDef · StatDef · CardDef.stats/data · Entity.tags/data     │
            └──────────────────────────────────────────────────────────────┘
                                   │
   ┌───────────────────────────────┼────────────────────────────────┐
   │  BEHAVIOURS (predicates)       │  EFFECTS (the only mutations)  │  REACTIONS (on entities)
   │  can(state,actor,action)       │  move/damage/heal/…            │  Trigger / Replacement /
   │  run → Effect[]                │  ~20 kinds, all serializable   │  DeathInterceptor / Aura
   └───────────────────────────────┴────────────────────────────────┘
                                   │
            ┌──────────────────────┴──────────────────────┐
            │  RESOLUTION PIPELINE (one code path)          │
            │  replacement → raw → trigger(depth-first)    │
            │  → SBA(death) → death interceptor → dying     │
            └───────────────────────────────────────────────┘
                                   │
            ┌──────────────────────┴──────────────────────┐
            │  DETERMINISM → snapshot / restore / replay    │
            └───────────────────────────────────────────────┘
```

---

## 2. State primitives

| Primitive | Shape | Notes |
|---|---|---|
| **Entity** | `{ id, area, owner, stats, resources?, tags: Set, data, mods?, damage?, auras?, triggers?, replacements?, interceptors? }` | `area` is its ONLY location concept — no `onboard` flag, no stored actions. `resources` (e.g. `actions`) are per-object spendable pools. |
| **Area** | `AreaDef { id, limit?, order?, shared?, inPlay? }` | `board/hand/deck` are conventions, not enum cases. `shared` = one global bucket (field/judgement); `inPlay` = participates in death. |
| **Player** | `{ id, hero, resources: Record<key,{cur,max}>, areas, vars }` | `resources` are spendable pools (mana/energy/rage in parallel); `vars` are generic counters. |
| **GameState** | players · entities(Map) · areas · `vars` (global) · turn{active,number,phase} · prompts · pending · seatOrder · counters · rng | fully serializable (closures handled by an ability registry). |

**Stat**: `StatDef { id, kind:'value'|'capacity', capOf?, role?:'health'|'attack'|'cost', default? }`.
The engine only knows **roles** (which stat is health / attack / cost), never the ids. `hp`/`maxHp`
derive via `capOf` + a shared damage counter; a game can declare `shield/maxShield`, `magicAtk`, `speed`,
etc.

---

## 3. Effect primitives — the complete list

All effects are plain serializable records; the whole game is a sequence of them.

| Group | Effects |
|---|---|
| **Zone** | `move {id,to,at?}` — the one location change |
| **Numbers** | `damage`, `heal`, `setStat`, `addStat` |
| **Entities** | `destroy`, `summon`, `setExhausted`, `addTag`, `removeTag` |
| **Players** | `draw`, `gainResource`, `setResource`, `spendResource`, `addVar`, `setVar` |
| **Flow** | `setPhase`, `nextPhase` |
| **Interaction** | `openPrompt`, `queuePrompt` (response windows + re-entrant chains) |
| **Stack (LIFO)** | `pushStack`, `counterStack`, `resolveStack` — spells/abilities on a last-in-first-out stack; a counter resolves first and can remove its target |
| **Death** | `sba` (run state-based deaths), `enterDying` (dying/rescue) |

`openPrompt`/`queuePrompt` carry `allow` (which behaviours are legal) and `onPass: Effect[]` (the
consequences of declining — so **passing is itself an action** with effects).

---

## 4. Reaction primitives — the four hooks

| Primitive | Meaning | Timing |
|---|---|---|
| **Trigger** | "after X happens, do Y" (depth-first insertion) | after an event |
| **Replacement** | "X would happen as A, make it B" (0 cancels) | before damage/heal |
| **DeathInterceptor** | "X would die, instead do Z" | before death |
| **Aura** | "continuously ±value over a scope" (pull-based, layered) | on every stat read |

These four are **orthogonal** and, empirically, every card effect lands in one of them.

- **Aura is LAYERED, not summed.** Each aura has `layer` (ascending apply order), `op`
  (`add`|`set`|`mul`|`min`|`max`, default `add`), and `order` (within-layer tiebreak; then source id, then
  aura index). The effective stat folds applicable auras in that deterministic order — so "set attack to 1"
  and "+2 attack" have a defined result and declaration order never matters. Aura **scope** is a shorthand
  string or a predicate `(state, source, target) => boolean` (tag/identity/distance/any rule).
- **Events** reactions subscribe to the 10 built-ins (`damage, heal, death, play, summon, attack, turnStart,
  turnEnd, phaseStart, varChange`) **and any custom event a ruleset raises** (`raise {name,data}` → a
  `{type:'custom'}` event; `Trigger.on = '<name>'`). This lets a game invent its own event vocabulary
  without an engine change.

---

## 5. Behaviour primitive — capability as a predicate

```ts
interface Behaviour {
  can(state, actor, action): true | '<refusal reason>';   // computed, never stored
  run(state, actor, action): { ok: true; effects: Effect[] } | { ok:false; reason };
}
```

Capabilities are **predicates over state** (mainly `actor.area`, stats, tags). The SAME entity can
"play" in `hand` and "attack" in `board` — nothing on the entity changes when it moves. Behaviours are
registered by name; a ruleset registers its own (`sq:*`) alongside the defaults (`play/attack/…/pass`).

---

## 6. The five orthogonalities that make "one model, many games" true

| # | Property | Consequence |
|---|---|---|
| 1 | **Area is a free string** | add judgement/equipment/shared-field zones with no engine change |
| 2 | **Stats are declared (`StatDef[]`)** | swap the whole attribute set per game (hp/atk/mana vs magicAtk/resist/speed) |
| 3 | **Capability is a predicate, not state** | Hearthstone "play from hand" and 三国杀 "杀 an in-range player" coexist without touching the engine |
| 4 | **Four orthogonal reaction hooks** | persistent / reactive / intercept / death-rewrite cover the rule space |
| 5 | **All mutations are serializable Effects** | determinism → snapshot / restore / replay / authoritative server, for free |

### How the two shipped game families differ purely in DATA

| | Hearthstone-like (default ruleset) | 三国杀 (`sanguosha.ts`) |
|---|---|---|
| Stats | `atk, hp/maxHp, cost` | `hp/maxHp` only |
| Resources | `mana` | none (cost is a card property, not a pool) |
| Areas in play | `board, weapon, hero` | `hero, equip, field(shared)` |
| Capability | play-from-hand / attack-from-board | 杀 (range-gated) / 闪 (response-only) / 桃 (rescue) |
| Death | immediate at hp≤0 | **field-effect interceptor** → 濒死 seat-ordered rescue |
| Turn | one `main` phase | phased; identities; win conditions |
| Distance | none | circular + equipment-modified |

Same engine, same pipeline, same primitives — only data + behaviours + reactions differ.

---

## 7. Known assumptions still baked in (honest gap list)

| Assumption | Status | Upgrade path |
|---|---|---|
| ~~`exhausted: boolean`~~ | **resolved**: now per-entity `resources` (`actions`), cost is a ruleset policy | — (attacks spend 1 AP; grant N for multi-action) |
| ~~`Trigger.on` fixed event name~~ | **resolved**: rulesets raise their own events (`raise` effect → `{type:'custom',name,data}`) and subscribe with `Trigger.on = '<name>'` | — (built-in events unchanged) |
| ~~Aura layering flat `Σ`~~ | **resolved**: layered fold (`layer`/`order`/`op` add·set·mul·min·max, deterministic tie-break) | — (CDA-style set-value now expressible) |
| ~~no LIFO priority stack~~ | **resolved**: `state.stack` + `pushStack`/`counterStack`/`resolveStack` (last-in-first-out; counterspell resolves before its target) | — |
| Effects are a closed union | by design | new mechanics that are not a composition of the ~20 effects need a new kind |
| Reactions return `Effect[]` (can't rewrite the event payload beyond damage/heal) | partial | generalise Replacement to any event |
| `resources` are integers | int | fractional/serialized pools if needed |

None of these blocks the games we ship today; they are the documented frontier.

---

## 8. Checklist: adding a new card game (no engine change)

1. **Areas** — declare `AreaDef[]` (add `shared`/`inPlay` as needed).
2. **Stats** — declare `StatDef[]` with `role` + `capOf` for health/attack/cost.
3. **Resources** — name the spendable pools (or none).
4. **Cards** — fill `CardDef.stats` / `CardDef.data` (suit/rank/identity are just data).
5. **Behaviours** — write `can`/`run` predicates for each legal action.
6. **Reactions** — attach `Trigger`/`Replacement`/`DeathInterceptor`/`Aura` (field effects live in a
   shared area).
7. **Win/lose** — a `death`-trigger or per-turn check setting `state.over`.
8. **Replay/snapshot** come free (register the starting factory).

This is exactly the path `sanguosha.ts` took; it touched **zero** files under `core/resolution/effects`.

---

## 9. Determinism, persistence, replay (why the model matters beyond rules)

Because every mutation is a serializable `Effect` and the RNG lives in `GameState`:

- **snapshot/restore** any moment (closures rebuilt from a named ability registry + `schemaVersion`);
- **replay** = seed + ordered action log, re-run deterministically (`applyReplayAction`);
- **authoritative server / delta transport / spectator** all reuse the same `viewOf` + replay primitives;
- the client and the server run the **same** rules module — no rule drift.

See `src/cardengine/persist.ts`, `src/server/ss-server.ts`.
