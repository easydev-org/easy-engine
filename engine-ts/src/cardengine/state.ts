// State construction + primitive queries for the card engine core. Pure functions over GameState.
import {
  type GameState, type Player, type PlayerId, type Entity, type EntityId,
  type CardDef, type AreaDef, type AreaState, type Target,
} from './core.js';

// ---- deterministic PRNG (mulberry32) ----
export function nextRng(state: GameState): number {
  let t = (state.rng += 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
export function randInt(state: GameState, n: number): number { return Math.floor(nextRng(state) * n); }

// ---- ids ----
let idCounter = 1;
export function resetIds() { idCounter = 1; }
export function allocId(): EntityId { return idCounter++; }

// ---- construction ----
export function makeArea(id: string, defs: AreaDef[]): AreaState {
  const def = defs.find((z) => z.id === id);
  return { id, items: [], ...(def?.limit !== undefined ? { limit: def.limit } : {}) };
}

export function createEntity(args: {
  def?: string; name: string; owner: PlayerId; area: string; stats?: Entity['stats']; tags?: string[]; data?: Entity['data'];
}): Entity {
  return {
    id: allocId(),
    def: args.def,
    name: args.name,
    owner: args.owner,
    area: args.area,
    stats: { ...(args.stats ?? {}) },
    tags: new Set(args.tags ?? []),
    data: { ...(args.data ?? {}) },
  };
}

export interface NewGameOpts {
  cards: Record<string, CardDef>;
  areas: AreaDef[];
  players: { name: string; heroName: string; heroHp: number; deck: string[] }[];
}

/** Build a fresh game: players with heroes, deck areas populated from card keys (shuffled). */
export function newGame(opts: NewGameOpts, seed = 1): GameState {
  resetIds();
  const state: GameState = {
    version: 1,
    players: [],
    entities: new Map(),
    cards: opts.cards,
    areaDefs: opts.areas,
    turn: { active: 0, number: 1 },
    log: [],
    rng: seed >>> 0,
  };
  opts.players.forEach((pcfg, idx) => {
    const id = idx as PlayerId;
    const hero = createEntity({ name: pcfg.heroName, owner: id, area: 'hero', stats: { hp: pcfg.heroHp, maxHp: pcfg.heroHp, atk: 0 }, data: { kind: 'hero' } });
    state.entities.set(hero.id, hero);
    const areas: Record<string, AreaState> = {};
    for (const a of opts.areas) areas[a.id] = makeArea(a.id, opts.areas);
    areas.hero!.items.push(hero.id);
    state.players.push({ id, name: pcfg.name, hero: hero.id, mana: 0, maxMana: 0, areas });
    for (const key of pcfg.deck) {
      const def = opts.cards[key];
      if (!def) continue;
      const card = createEntity({
        def: key, name: def.name, owner: id, area: 'deck',
        stats: {
          cost: def.cost,
          ...(def.atk !== undefined ? { atk: def.atk } : {}),
          ...(def.hp !== undefined ? { hp: def.hp, maxHp: def.hp } : {}),
          ...(def.durability !== undefined ? { durability: def.durability, maxDurability: def.durability } : {}),
        },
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
export function area(state: GameState, p: PlayerId, a: string): AreaState { return state.players[p]!.areas[a]!; }
export function inArea(state: GameState, p: PlayerId, a: string): Entity[] {
  return area(state, p, a).items.map((id) => state.entities.get(id)!).filter(Boolean);
}
export function areaCount(state: GameState, p: PlayerId, a: string): number { return area(state, p, a).items.length; }

/** Is the entity currently in the given area? (the core predicate capabilities are built on) */
export function isIn(e: Entity | undefined, a: string): boolean { return !!e && e.area === a; }

/** Resolve a Target to the entity it points to (player target → that player's hero). */
export function resolveTarget(state: GameState, t: Target | undefined): Entity | undefined {
  if (!t || t.kind === 'none') return undefined;
  if (t.kind === 'entity') return state.entities.get(t.id);
  return hero(state, t.id);
}

/** Is there room in the area (respecting limit)? */
export function areaHasRoom(state: GameState, p: PlayerId, a: string): boolean {
  const as = area(state, p, a);
  return as.limit === undefined || as.items.length < as.limit;
}
