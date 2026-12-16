// Card engine core — a self-contained, deterministic model for turn-based card games.
// No DOM, no Pixi, no Node: pure data + pure functions, so the SAME code runs on a client, an
// authoritative server, and in unit tests.
//
// DESIGN INVARIANTS (deliberate, to support WILDLY different card games):
//  1. An entity has exactly ONE `area` string — there is no `onboard` flag, no per-area action list.
//     `board`, `hand`, `deck` are just string values; games may add any area at any time (secrets,
//     weapons, discard, exile, command zone, …) and set per-area limits.
//  2. What an entity *can do* is never stored. Capabilities are PREDICATES over state (chiefly the
//     entity's current `area` + stats + tags), evaluated on demand: "when area = hand, it can play;
//     when area = board, it can attack". This is what lets one engine host very different rulesets.
//  3. Every mutation is an Effect. Behaviours validate and return effects; zone movement is just one
//     effect among many, never a special case.

// ---------------------------------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------------------------------
export type EntityId = number;
export type PlayerId = number;

/** An area is just a named bucket with an optional capacity. Areas are DATA (strings), not enum cases. */
export interface AreaDef {
  id: string;
  /** max entities allowed; undefined = unlimited */
  limit?: number;
  /** draw/render order hint: 'top' means index 0 is the top (decks), 'end' appends (boards/hands) */
  order?: 'top' | 'end';
}

export interface AreaState {
  id: string;
  /** ordered entity ids */
  items: EntityId[];
  limit?: number;
}

// ---------------------------------------------------------------------------------------------------
// Components (traits). An entity carries whichever data applies; there is no fixed schema per type.
// ---------------------------------------------------------------------------------------------------
export type StatKey = 'atk' | 'hp' | 'maxHp' | 'durability' | 'maxDurability' | 'armor' | 'cost';

/** Card definition — the immutable template a card entity refers to. Cards declare NO action list:
 *  capabilities are derived from area/state by the ruleset's behaviour predicates. */
export interface CardDef {
  key: string;
  name: string;
  cost: number;
  /** a free-form kind tag (minion/spell/weapon/hero/skill/…) — rulesets read it, the engine doesn't */
  kind: string;
  atk?: number;
  hp?: number;
  durability?: number;
  /** behaviour-specific params (dmg/heal/summon/branches/…) */
  data?: Record<string, number | string | boolean>;
}

/** Mutable per-entity stats. Only the keys present are meaningful for that entity. */
export type Stats = Partial<Record<StatKey, number>>;

/** A single entity (hero, minion, card-in-hand, weapon, skill, …). `area` is its ONLY location concept. */
export interface Entity {
  id: EntityId;
  /** the card this entity was created from (undefined for tokens / heroes) */
  def?: string;
  name: string;
  owner: PlayerId;
  /** the entity's current area id (a free-form string; 'hand'/'board'/'deck' are just conventions) */
  area: string;
  stats: Stats;
  /** per-turn flag (attacked / used this turn) */
  exhausted?: boolean;
  /** arbitrary tags for predicate matching (taunt, divineShield, frozen, …) */
  tags: Set<string>;
  /** gameplay data for behaviours (a spell's damage/heal, a weapon's params, …) */
  data: Record<string, number | string | boolean>;
}

/** A player: id, name, hero entity, mana, and their areas. */
export interface Player {
  id: PlayerId;
  name: string;
  hero: EntityId;
  mana: number;
  maxMana: number;
  areas: Record<string, AreaState>;
}

export interface GameState {
  version: 1;
  players: Player[];
  entities: Map<EntityId, Entity>;
  cards: Record<string, CardDef>;
  areaDefs: AreaDef[];
  turn: { active: PlayerId; number: number };
  log: LogEntry[];
  rng: number; // deterministic PRNG state
  over?: { winner: PlayerId | 'draw' };
}

// ---------------------------------------------------------------------------------------------------
// Action / effect model. Actions are the ONLY way to mutate the game.
// ---------------------------------------------------------------------------------------------------

export type Target = { kind: 'entity'; id: EntityId } | { kind: 'player'; id: PlayerId } | { kind: 'none' };

export interface Action {
  /** behaviour name: 'play' | 'attack' | 'cast' | 'heroPower' | 'chooseOne' | … (ruleset-defined) */
  type: string;
  /** the entity performing the action (card in hand, minion, hero, skill) */
  actor: EntityId;
  /** the player issuing it */
  player: PlayerId;
  target?: Target;
  /** for chooseOne */
  choice?: number;
}

/** One primitive mutation. Behaviours expand into these; effects are applied atomically in order. */
export type Effect =
  | { kind: 'move'; id: EntityId; to: string; at?: 'top' | 'end' }
  | { kind: 'damage'; target: Target; amount: number }
  | { kind: 'heal'; target: Target; amount: number }
  | { kind: 'setStat'; id: EntityId; stat: StatKey; value: number }
  | { kind: 'addStat'; id: EntityId; stat: StatKey; amount: number }
  | { kind: 'destroy'; id: EntityId }
  | { kind: 'summon'; player: PlayerId; def: string; area?: string }
  | { kind: 'draw'; player: PlayerId; n: number }
  | { kind: 'gainMana'; player: PlayerId; n: number }
  | { kind: 'spendMana'; player: PlayerId; n: number }
  | { kind: 'setExhausted'; id: EntityId; value: boolean }
  | { kind: 'addTag'; id: EntityId; tag: string }
  | { kind: 'removeTag'; id: EntityId; tag: string };

export interface LogEntry { turn: number; player: PlayerId; text: string; }

export type ActionResult = { ok: true; effects: Effect[] } | { ok: false; reason: string };
