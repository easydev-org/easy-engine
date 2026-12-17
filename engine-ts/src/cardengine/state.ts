// State construction + primitive queries for the card engine core. Pure functions over GameState.
import {
  type GameState, type Player, type PlayerId, type Entity, type EntityId,
  type CardDef, type AreaDef, type AreaState, type Target, type StatDef, type Stats, type Resource,
  type SlotKey, type Slot,
} from './core.js';

// ---- deterministic PRNG (mulberry32) ----
export function nextRng(state: GameState): number {
  let t = (state.rng += 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
export function randInt(state: GameState, n: number): number { return Math.floor(nextRng(state) * n); }

// ---- ids (allocated from state.counters so they are part of the snapshot, not module-global) ----
export function allocId(state: GameState): EntityId { return state.counters.nextId++; }
export function allocSummonId(state: GameState): EntityId { return state.counters.nextSummonSeq++; }

// ---- construction ----
/** Is `id` a global (shared) area in this game? */
export function isSharedArea(state: GameState, id: string): boolean {
  return !!state.areaDefs.find((d) => d.id === id)?.shared;
}

export function makeArea(id: string, defs: AreaDef[]): AreaState {
  const def = defs.find((z) => z.id === id);
  return { id, items: [], ...(def?.limit !== undefined ? { limit: def.limit } : {}) };
}

export function createEntity(state: GameState, args: {
  def?: string; name: string; owner: PlayerId; area: string; slot?: SlotKey; stats?: Entity['stats']; tags?: string[]; data?: Entity['data'];
}): Entity {
  return {
    id: allocId(state),
    def: args.def,
    name: args.name,
    owner: args.owner,
    area: args.area,
    ...(args.slot !== undefined ? { slot: args.slot } : {}),
    stats: { ...(args.stats ?? {}) },
    tags: new Set(args.tags ?? []),
    data: { ...(args.data ?? {}) },
  };
}

export interface NewGameOpts {
  cards: Record<string, CardDef>;
  areas: AreaDef[];
  /** the game's pluggable stat table (atk/hp/mana/armor/…) */
  statDefs: StatDef[];
  /** turn phase order; defaults to a single 'main' phase (perpetual main step) */
  phases?: string[];
  /** initial global counters */
  vars?: Record<string, number>;
  /** seating order for ordered queries (default 0..n-1) */
  seatOrder?: PlayerId[];
  players: { name: string; heroName: string; heroStats: Stats; deck: string[] }[];
}

/** Build a fresh game: players with heroes, deck areas populated from card keys (shuffled). */
export function newGame(opts: NewGameOpts, seed = 1): GameState {
  const state: GameState = {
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
    seatOrder: opts.seatOrder ?? opts.players.map((_, i) => i as PlayerId),
    rng: seed >>> 0,
  };
  // create global shared areas once (not per player)
  for (const a of opts.areas) if (a.shared) state.shared[a.id] = makeArea(a.id, opts.areas);
  opts.players.forEach((pcfg, idx) => {
    const id = idx as PlayerId;
    const hero = createEntity(state, { name: pcfg.heroName, owner: id, area: 'hero', stats: { ...pcfg.heroStats }, data: { kind: 'hero' } });
    hero.damage = 0;
    state.entities.set(hero.id, hero);
    const areas: Record<string, AreaState> = {};
    for (const a of opts.areas) if (!a.shared) areas[a.id] = makeArea(a.id, opts.areas);
    areas.hero!.items.push(hero.id);
    state.players.push({ id, name: pcfg.name, hero: hero.id, resources: {}, areas, vars: {} });
    for (const key of pcfg.deck) {
      const def = opts.cards[key];
      if (!def) continue;
      const card = createEntity(state, {
        def: key, name: def.name, owner: id, area: 'deck',
        stats: { ...(def.stats ?? {}) },
        data: { kind: def.kind, ...(def.data ?? {}) },
      });
      card.damage = 0;
      state.entities.set(card.id, card);
      areas.deck!.items.push(card.id);
    }
    shuffle(state, areas.deck!.items);
  });
  return state;
}

export function shuffle(state: GameState, arr: EntityId[]) {
  for (let i = arr.length - 1; i > 0; i--) { const j = randInt(state, i + 1); [arr[i], arr[j]] = [arr[j]!, arr[i]!]; }
}

// ---- queries ----
export function entity(state: GameState, id: EntityId): Entity | undefined { return state.entities.get(id); }
export function hero(state: GameState, p: PlayerId): Entity { return state.entities.get(state.players[p]!.hero)!; }
export function area(state: GameState, p: PlayerId, a: string): AreaState {
  const shared = state.shared[a];
  if (shared) return shared;
  return state.players[p]!.areas[a]!;
}
export function inArea(state: GameState, p: PlayerId, a: string): Entity[] {
  return area(state, p, a).items.map((id) => state.entities.get(id)!).filter(Boolean);
}
export function areaCount(state: GameState, p: PlayerId, a: string): number { return area(state, p, a).items.length; }

/** The entity occupying a slot in an area (per-player or shared), or undefined if the slot is EMPTY.
 *  Empty slots are never entities — occupancy is derived from entities' (area, slot). */
export function occupant(state: GameState, p: PlayerId, zone: string, slot: SlotKey): Entity | undefined {
  for (const e of inArea(state, p, zone)) if (e.slot === slot) return e;
  return undefined;
}
/** All entities currently in an area that have a slot, as a map slot -> entity. */
export function slotMap(state: GameState, p: PlayerId, zone: string): Map<SlotKey, Entity> {
  const out = new Map<SlotKey, Entity>();
  for (const e of inArea(state, p, zone)) if (e.slot !== undefined) out.set(e.slot, e);
  return out;
}
/** Move an entity to a location (area + optional slot). If another entity occupies the slot, it is
 *  displaced to the same area without a slot (rules can remove/override it as they like). */
export function moveToSlot(state: GameState, id: EntityId, to: Slot): void {
  const e = entity(state, id); if (!e) return;
  const p = state.players[e.owner]!;
  if (to.slot !== undefined) {
    const occ = occupant(state, e.owner, to.zone, to.slot);
    if (occ && occ.id !== id) occ.slot = undefined;
  }
  const from = state.shared[e.area] ?? p.areas[e.area];
  if (from) from.items = from.items.filter((x) => x !== id);
  const dest = state.shared[to.zone] ?? p.areas[to.zone];
  if (!dest) return;
  dest.items.push(id);
  e.area = to.zone;
  if (to.slot !== undefined) e.slot = to.slot; else delete e.slot;
}

/** Read (and lazily create) an entity's resource pool by key. */
export function entityResource(e: Entity, key: string): Resource {
  const r = (e.resources ??= {});
  return (r[key] ??= { cur: 0, max: 0 });
}

/** Read (and lazily create) a player's resource pool by key. */
export function resource(state: GameState, p: PlayerId, key: string): { cur: number; max: number } {
  const pl = state.players[p]!;
  return (pl.resources[key] ??= { cur: 0, max: 0 });
}

/** Is the entity currently in the given area? (the core predicate capabilities are built on) */
export function isIn(e: Entity | undefined, a: string): boolean { return !!e && e.area === a; }

/** Resolve a Target to the entity it points to (player target → that player's hero). */
export function resolveTarget(state: GameState, t: Target | undefined): Entity | undefined {
  if (!t || t.kind === 'none') return undefined;
  if (t.kind === 'entity') return state.entities.get(t.id);
  if (t.kind === 'slot') {
    // a slot target resolves to whoever occupies it (undefined if EMPTY) — shared first, then player areas
    const shared = state.shared[t.zone];
    if (shared) return occupant(state, 0, t.zone, t.slot);
    for (const p of state.players) { const e = occupant(state, p.id, t.zone, t.slot); if (e) return e; }
    return undefined;
  }
  return hero(state, t.id);
}

/** Is there room in the area (respecting limit)? */
export function areaHasRoom(state: GameState, p: PlayerId, a: string): boolean {
  const as = area(state, p, a);
  return as.limit === undefined || as.items.length < as.limit;
}
