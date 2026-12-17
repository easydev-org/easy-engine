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
/** A position inside an area: a cell/intersection/point key (grid or list). Empty slots are NOT entities:
 *  occupancy is derived from entities whose (area, slot) match; an empty slot is simply nobody. */
export type SlotKey = string | number;
/** A destination/location: an area (optionally at a slot). */
export interface Slot { zone: string; slot?: SlotKey }

/** An area is just a named bucket with an optional capacity. Areas are DATA (strings), not enum cases. */
export interface AreaDef {
  id: string;
  /** max entities allowed; undefined = unlimited */
  limit?: number;
  /** draw/render order hint: 'top' means index 0 is the top (decks), 'end' appends (boards/hands) */
  order?: 'top' | 'end';
  /** a GLOBAL area not owned by any player (battlefield, judgement zone, shared discard, …).
   *  Omitted/false = one instance per player. Shared areas are visible to all and owned by none. */
  shared?: boolean;
  /** entities in this area are IN PLAY and participate in death (state-based actions). Areas like
   *  hand/deck/graveyard are not. This is how "where can something die" becomes data, not a constant. */
  inPlay?: boolean;
  /** 'list' (default, ordered items) or 'grid' (addressable slots, e.g. a chess/gomoku board). A grid area
   *  only makes `slot` meaningful; occupancy is derived from entities, so empty slots are just absent. */
  shape?: 'list' | 'grid';
  /** grid dimensions (shape:'grid'); rules may read them or ignore them for sparse boards. */
  rows?: number;
  cols?: number;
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
/**
 * Stats are PLUGGABLE: the engine never hardcodes atk/hp/mana. A game declares its stat table
 * (StatDef[]) with any ids it likes — game A: hp/atk/mana; game B adds armor; game C adds
 * magicAtk/resist/speed. The engine only needs `role` semantics (which stat is health, attack, cost).
 */
export type StatKey = string;

export interface StatDef {
  id: string;
  /** 'capacity' = a max/limit (e.g. maxHp); 'value' = a normal stat (default) */
  kind?: 'value' | 'capacity';
  /** for a value stat derived from a capacity: current = capacity − accumulated damage (e.g. hp of maxHp) */
  capOf?: string;
  /** semantic role the engine/behaviours can rely on (damage hits health, attack reads attack, cost spends cost) */
  role?: 'health' | 'attack' | 'cost';
  /** starting value if not given */
  default?: number;
  min?: number;
  max?: number;
}

/** Card definition — the immutable template a card entity refers to. Cards declare NO action list:
 *  capabilities are derived from area/state by the ruleset's behaviour predicates. */
export interface CardDef {
  key: string;
  name: string;
  /** a free-form kind tag (minion/spell/weapon/hero/skill/…) — rulesets read it, the engine doesn't */
  kind: string;
  /** initial stats keyed by the game's StatDef ids (any names the ruleset declares) */
  stats?: Stats;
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
  /** optional position inside a grid area (e.g. a board cell/intersection). Cards in list areas omit it.
   *  An EMPTY slot is not an entity: `occupant(state, zone, slot)` returning undefined means empty. */
  slot?: SlotKey;
  stats: Stats;
  /** per-entity spendable resources (action points, charges, ammo, …) keyed by any name. This replaces
   *  the old hardcoded `exhausted` flag: an attack that "costs 1 action point" is just a ruleset rule. */
  resources?: Record<string, Resource>;
  /** arbitrary tags for predicate matching (taunt, divineShield, frozen, …) */
  tags: Set<string>;
  /** gameplay data for behaviours (a spell's damage/heal, a weapon's params, …) */
  data: Record<string, number | string | boolean>;
  /** permanent stat modifiers (buffs/debuffs that persist with no source); layered under auras */
  mods?: Partial<Record<StatKey, number>>;
  /** accumulated damage; effective hp = layered maxHp − damage (so maxHp auras don't "heal") */
  damage?: number;
  /** continuous (aura) modifiers this entity projects onto others while it's in play */
  auras?: Aura[];
  /** triggered abilities (push-based): "when X happens, do Y" with depth-first insertion resolution */
  triggers?: Trigger[];
  /** replacement effects (interception): rewrite or cancel damage/heal before it happens */
  replacements?: Replacement[];
  /** death interceptors: step in when a lethal entity WOULD die (e.g. a field effect that turns
   *  a lethal player into a 'dying' state with a rescue prompt instead of killing them) */
  interceptors?: DeathInterceptor[];
  /** attached child entities (marks/enchantments/etc.) — a formal mount point so "attach an aura/mark
   *  to THIS entity" has a real location instead of encoding it in data. Aura/trigger sources among them
   *  project while the host is in play; anonymous stat aura projections go in `auraProjections`. */
  attachments?: EntityId[];
  /** mounted stat projections: stat auras contributed to the HOST by attached children (additive/layered).
   *  Lets you "give a specific minion +N/+N" without a free-floating source entity. */
  auraProjections?: Aura[];
}

/**
 * A death interceptor lets any live entity (typically a FIELD effect living in a shared area) react
 * to a lethal entity instead of it dying. Returning effects substitutes the death — e.g. a 三国杀
 * field effect returns [{kind:'enterDying',...}] when the victim has tag 'player'. Returning nothing
 * lets the death proceed. This keeps "rescue" as RULESET DATA, not an engine flag.
 */
export interface DeathInterceptor {
  when: (state: GameState, victim: Entity, self: Entity) => boolean;
  /** effects to run INSTEAD of dying (may open prompts); empty/undefined = allow the death */
  intercept: (state: GameState, victim: Entity, self: Entity) => Effect[] | undefined;
}

/** A spendable resource with a current value and an optional cap (mana, energy, rage, ammo, …). Games
 *  may declare ANY number of them; there is no privileged "mana". */
export interface Resource { cur: number; max: number }

/** A player: id, name, hero entity, resources, and their areas. */
export interface Player {
  id: PlayerId;
  name: string;
  hero: EntityId;
  /** spendable resources keyed by any name the ruleset wants ('mana', 'energy', 'rage', …). A game can
   *  run several in parallel; cost-paying rules pick which key to debit. */
  resources: Record<string, Resource>;
  areas: Record<string, AreaState>;
  /** generic per-player counters (marks, storm, victory points, …) — not spendable pools */
  vars: Record<string, number>;
}

/** The game-flow state machine. A game can be strict turn-based (queue of seats, one actor at a time),
 *  simultaneous (actor = null), phase-stepped (phases[]), or have no flow at all. The engine never assumes
 *  a shape; it only offers `canAct` (a predicate) + `advanceFlow`. */
export interface GameFlow {
  /** ordered list of step/phase names for this game */
  steps: string[];
  /** index into steps (current step) */
  step: number;
  /** who may act now; null = simultaneous / anyone */
  actor: PlayerId | null;
  /** upcoming actors (turn order); popped by advanceFlow */
  queue: PlayerId[];
  /** monotonic turn counter (for display / "round N") */
  round: number;
}

export interface GameState {
  version: 1;
  /** monotonic id counters kept IN the state (not module globals) so two games never collide and a
   *  snapshot is self-contained: nextId allocates entity ids, nextSummonSeq allocates token ids. */
  counters: { nextId: EntityId; nextSummonSeq: EntityId };
  players: Player[];
  entities: Map<EntityId, Entity>;
  cards: Record<string, CardDef>;
  areaDefs: AreaDef[];
  /** GLOBAL areas shared by all players (field/table/judgement/…) keyed by area id. */
  shared: Record<string, AreaState>;
  /** GLOBAL counters any ruleset can read/write (turn count, storm, judgement marks, …). */
  vars: Record<string, number>;
  /** the game's pluggable stat table (atk/hp/mana/armor/… — whatever the ruleset declares) */
  statDefs: StatDef[];
  /** the ordered list of steps/phases for this game (e.g. ['start','main','end'] or
   *  三国杀-style ['prepare','judge','draw','play','discard','end']). Data. */
  phases: string[];
  /** GAME-FLOW primitive: who may act, in what step. `actor === null` = simultaneous (everyone may act).
   *  This is the authority now; `turn` below is a convenience mirror kept for compatibility. */
  flow: GameFlow;
  /** convenience mirror of flow (active actor / turn number / current step). Do not treat as authority. */
  turn: { active: PlayerId; number: number; phase: string };
  log: LogEntry[];
  rng: number; // deterministic PRNG state
  over?: { winner: PlayerId | 'draw' };
  /** an open response window: a player may act OUT OF TURN (e.g. play a spell on the opponent's turn) */
  prompt?: Prompt | undefined;
  /** further windows to open, in order, after the current one closes (multi-player queries / counter chains) */
  promptQueue: Prompt[];
  /** a lethal entity mid-rescue (a death interceptor entered the dying state); it is NOT dead yet */
  dying?: { entity: EntityId } | null;
  /** seating order used for ordered queries (rescue, 无懈可击 chains); defaults to 0..n-1 */
  seatOrder: PlayerId[];
  /** remaining effects to resolve after the prompt closes (the paused continuation) */
  pending: Effect[];
  /** LIFO resolution stack (top = end). Empty in the direct/immediate model; used when a game pushes
   *  spells/abilities intending LIFO resolution (MTG-style priority). */
  stack: StackItem[];
  /** monotonic id source for stack items */
  nextStackId: number;
  /** free-form per-game scratch state (e.g. Blackjack's multi-hand box). Serialized in snapshots. Rulesets
   *  and game modules use it for structure that doesn't fit entities/zones; the engine never reads it. */
  box?: unknown;
}

// ---------------------------------------------------------------------------------------------------
// Action / effect model. Actions are the ONLY way to mutate the game.
// ---------------------------------------------------------------------------------------------------

export type Target =
  | { kind: 'entity'; id: EntityId }
  | { kind: 'player'; id: PlayerId }
  /** a board position — may be EMPTY. Actions can target slots directly (place / move-to). */
  | { kind: 'slot'; zone: string; slot: SlotKey }
  | { kind: 'none' };

export interface Action {
  /** behaviour name: 'play' | 'attack' | 'cast' | 'heroPower' | 'chooseOne' | … (ruleset-defined) */
  type: string;
  /** the entity performing the action (card in hand, minion, hero, skill) */
  actor: EntityId;
  /** the player issuing it */
  player: PlayerId;
  /** the object being moved/played (optional: a placement may act from the player, not an entity) */
  from?: Target;
  /** where it goes (entity, player, or a SLOT which may be empty) */
  to?: Target;
  /** legacy/general target (attack, spell target, …) — same Target union incl. slots */
  target?: Target;
  /** for chooseOne */
  choice?: number;
}

/** One primitive mutation. Behaviours expand into these; effects are applied atomically in order. */
export type Effect =
  | { kind: 'move'; id: EntityId; to: string | Slot; at?: 'top' | 'end' }
  /** create a new entity at a location (possibly an empty SLOT) — used by placement games (gomoku/chess setup) */
  | { kind: 'place'; player: PlayerId; def: string; to: Slot; data?: Record<string, number | string | boolean> }
  | { kind: 'damage'; target: Target; amount: number; source?: EntityId }
  | { kind: 'heal'; target: Target; amount: number; source?: EntityId }
  | { kind: 'setStat'; id: EntityId; stat: StatKey; value: number }
  | { kind: 'addStat'; id: EntityId; stat: StatKey; amount: number }
  | { kind: 'destroy'; id: EntityId }
  | { kind: 'summon'; player: PlayerId; def: string; area?: string }
  | { kind: 'draw'; player: PlayerId; n: number }
  | { kind: 'gainResource'; player: PlayerId; key: string; n: number }
  | { kind: 'setResource'; player: PlayerId; key: string; cur?: number; max?: number }
  | { kind: 'spendResource'; player: PlayerId; key: string; n: number }
  | { kind: 'gainEntityResource'; id: EntityId; key: string; n: number }
  | { kind: 'setEntityResource'; id: EntityId; key: string; cur?: number; max?: number }
  | { kind: 'spendEntityResource'; id: EntityId; key: string; n: number }
  | { kind: 'addTag'; id: EntityId; tag: string }
  | { kind: 'removeTag'; id: EntityId; tag: string }
  | { kind: 'addVar'; key: string; amount: number; player?: PlayerId }
  | { kind: 'setVar'; key: string; value: number; player?: PlayerId }
  | { kind: 'setPhase'; phase: string }
  | { kind: 'nextPhase' }
  /** advance the flow primitive to its next step/actor (fires the flow's next step) */
  | { kind: 'advanceFlow' }
  | { kind: 'openPrompt'; player: PlayerId; reason: string; allow?: string[]; onPass?: Effect[] }
  /** append another window after the current one (multi-player query / counter chain) */
  | { kind: 'queuePrompt'; player: PlayerId; reason: string; allow?: string[]; onPass?: Effect[] }
  /** run state-based actions (deaths) again — used internally by the dying/rescue flow */
  | { kind: 'sba' }
  /** mark an entity DYING and open a save-ask for each seat in `order` (the rescue protocol as data) */
  | { kind: 'enterDying'; entity: EntityId; order?: PlayerId[]; allow?: string[] }
  /** raise a RULESET-DEFINED event ('custom'); triggers with on === name fire, depth-first */
  | { kind: 'raise'; name: string; data?: Record<string, number | string | boolean> }
  /** push effects onto the LIFO stack (does NOT resolve yet) */
  | { kind: 'pushStack'; label: string; effects: Effect[]; source?: EntityId; controller?: PlayerId }
  /** remove the stack item with this id (a counter resolving before its target) */
  | { kind: 'counterStack'; id: number }
  /** pop and resolve items LIFO until the stack is empty (or a prompt pauses it) */
  | { kind: 'resolveStack' };

export interface LogEntry { turn: number; player: PlayerId; text: string; }

/** One entry on the LIFO resolution stack. `effects` run when this item RESOLVES (popped). Pushing is
 *  not resolving: later pushes sit on top and resolve first (last-in-first-out), which is what lets a
 *  counterspell resolve before — and cancel — the spell it targets. */
export interface StackItem {
  id: number;
  label: string;
  /** the effects that resolve when this item is popped; may itself push more items */
  effects: Effect[];
  /** who put it there (for targeting / logging) */
  controller?: PlayerId;
  /** the entity that created it (e.g. the spell card), for counter effects */
  source?: EntityId;
}

/** A response window: `player` may take an action even though it is not their turn. `allow` limits which
 *  behaviours are legal in the window (e.g. only 'play'). Cleared by responding or passing. */
export interface Prompt {
  player: PlayerId;
  reason: string;
  allow?: string[];
  /** if this window belongs to a dying-rescue sequence, the entity being saved (cancelled if it's saved) */
  dyingOf?: EntityId;
  /** effects applied if the prompted player DECLINES (passes). Passing is itself an action; these are
   *  its consequences — e.g. "if you don't play 闪, take this damage". */
  onPass?: Effect[];
}


/**
 * A continuous modifier an entity projects onto others (pull-based, recomputed on read).
 * `scope` may be a PREDICATE over (state, source, target) — so range/identity/tag-based auras need no
 * engine change — or a shorthand string for the common cases.
 */
export type AuraScope =
  | 'self' | 'allMinions' | 'friendlyMinions' | 'enemyMinions' | 'friendlyCharacters'
  | ((state: GameState, source: Entity, target: Entity) => boolean);

/** How an aura combines with the running value. */
export type AuraOp = 'add' | 'set' | 'mul' | 'min' | 'max';

/**
 * Auras are LAYERED, not summed: the effective stat folds every applicable aura in a deterministic order
 *   sort key = (layer asc, order asc, sourceId asc, index asc)
 * so "set attack to 1" and "+2 attack" have a defined, stable result regardless of insertion order —
 * exactly the ordering a real aura system needs. `op` defaults to 'add' (layer 0), which is why simple
 * +N auras still behave like plain addition.
 */
export interface Aura {
  stat: StatKey;
  amount: number;
  scope: AuraScope;
  /** application layer; lower applied first. Default 0. e.g. 0=modifiers, 2=set-value(CDA), 3=multiply. */
  layer?: number;
  /** operator applied at this layer. Default 'add'. */
  op?: AuraOp;
  /** within-layer tiebreak (lower first); ties then break by source id, then aura index. */
  order?: number;
}

/** A triggered ability: when an event matching `on` occurs, run these effects (depth-first inserted). */
export interface Trigger {
  on: string; // GameEvent type
  when?: (state: GameState, ev: GameEvent, self: Entity) => boolean;
  run: (state: GameState, ev: GameEvent, self: Entity) => Effect[];
}

/**
 * A replacement effect: intercept an event BEFORE it applies and rewrite it (the "前/改为" hook).
 *  - for damage/heal: `replace` returns the new amount (0 cancels).
 *  - for any other event: return an object of effects to run INSTEAD, or void to let it through.
 * `on` may be any built-in event type OR a custom event name (like Trigger).
 */
export type ReplacementReturn = number | void | Effect[];
export interface Replacement {
  on: string;
  when: (state: GameState, ev: GameEvent, self: Entity) => boolean;
  /** damage/heal: new amount; other events: Effect[] to run instead (void = pass through). */
  replace: (state: GameState, ev: GameEvent, self: Entity) => ReplacementReturn;
}

/** Events flow through the resolution pipeline (triggers subscribe to these). */
export type GameEvent =
  | { type: 'damage'; target: EntityId; amount: number; source?: EntityId }
  | { type: 'heal'; target: EntityId; amount: number; source?: EntityId }
  | { type: 'death'; target: EntityId }
  | { type: 'play'; card: EntityId; player: PlayerId }
  | { type: 'summon'; target: EntityId; player: PlayerId }
  | { type: 'attack'; attacker: EntityId; target: EntityId }
  | { type: 'turnStart'; player: PlayerId }
  | { type: 'turnEnd'; player: PlayerId }
  | { type: 'phaseStart'; player: PlayerId; phase: string }
  | { type: 'varChange'; key: string; value: number; delta: number; player?: PlayerId }
  /** a RULESET-DEFINED event: any name + arbitrary scalar payload. Raise it with the `raise` effect and
   *  subscribe with Trigger.on = '<name>'. This is how a game introduces its own event vocabulary without
   *  an engine change. */
  | { type: 'custom'; name: string; data?: Record<string, number | string | boolean> };

export type ActionResult = { ok: true; effects: Effect[] } | { ok: false; reason: string };
