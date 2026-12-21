// A MINIMAL but genuinely playable 三国杀-style ruleset, built entirely on the generic cardengine.
// It exists to prove the engine can host a very different game than Hearthstone:
//
//  - 4 players, identity game (主公/忠臣/反贼/反贼), circular seating + DISTANCE,
//  - cards carry suit/rank in `data` (judgement reads them — 判定 is RULESET code),
//  - 杀 asks the target to play 闪 via a RESPONSE WINDOW whose onPass is the damage (放弃 = action),
//  - 桃 heals; lethal heroes enter 濒死 via a FIELD-EFFECT interceptor (no engine death flag),
//  - phases + win conditions.
//
// Nothing here is an engine special case: it is all data + behaviours + field effects over the core.
// combat (damage/heal/death) is a LIBRARY — this ruleset opts into it
import './combat.js';
import {
  type GameState, type PlayerId, type EntityId, type CardDef, type AreaDef, type StatDef,
  type Effect, type Action, type ActionResult, type Entity,
} from './core.js';
import { newGame, area, inArea, areaHasRoom, resolveTarget, entity, hero as heroEnt, randInt, entityResource } from './state.js';
import { register, perform, applyEffects, pass as passFn } from './effects.js';
import { resolveEffect } from './resolution.js';
import { registerAbility, markAbility, registerFactory, snapshot, restore as restoreSnapshot, type SerializedGame } from './persist.js';

// ---------------------------------------------------------------------------------------------------
// Areas / stats / card library
// ---------------------------------------------------------------------------------------------------
export const SG_AREAS: AreaDef[] = [
  { id: 'deck', order: 'top' },
  { id: 'hand', order: 'end' },
  { id: 'equip', limit: 4 },
  { id: 'judge', order: 'end' },
  { id: 'hero', inPlay: true },
  { id: 'graveyard' },
  // a GLOBAL, in-play field zone where the 濒死 rule lives as a field effect
  { id: 'field', shared: true, inPlay: true },
];

export const SG_STATS: StatDef[] = [
  { id: 'maxHp', kind: 'capacity', default: 4 },
  { id: 'hp', capOf: 'maxHp', role: 'health' },
];

export type Identity = 'lord' | 'loyalist' | 'rebel';

/** Card library. stats/suit/rank are all just DATA the ruleset reads. */
export const SG_CARDS: Record<string, CardDef> = {
  sha: { key: 'sha', name: '杀', kind: 'sha', data: { suit: 'spade' } },
  shan: { key: 'shan', name: '闪', kind: 'shan', data: { suit: 'heart' } },
  tao: { key: 'tao', name: '桃', kind: 'tao', data: { suit: 'heart' } },
  // equipment: range = attack range bonus; horseAtk/-Def = offensive/defensive horse; slot for uniqueness
  sword: { key: 'sword', name: '青釭剑', kind: 'equip', data: { slot: 'weapon', range: 1 } },
  crossbow: { key: 'crossbow', name: '诸葛连弩', kind: 'equip', data: { slot: 'weapon', range: 1, unlimitedSha: true } },
  horseAtk: { key: 'horseAtk', name: '赤兔(-1马)', kind: 'equip', data: { slot: 'horseAtk', horseAtk: 1 } },
  horseDef: { key: 'horseDef', name: '的卢(+1马)', kind: 'equip', data: { slot: 'horseDef', horseDef: 1 } },
  // trick: 决斗 — the two players alternate playing 杀; first to fail takes 1 damage from the other
  duel: { key: 'duel', name: '决斗', kind: 'trick', data: { trick: 'duel' } },
};

// Suits/ranks are dealt per instance (a real deck has many copies) — assign at creation.
const SUITS = ['spade', 'heart', 'club', 'diamond'] as const;

export interface SGOpts {
  seed?: number;
  /** identity per seat; defaults to 主公/忠臣/反贼/反贼 for 4 players */
  identities?: Identity[];
  /** deck size per player (all 杀/闪/桃 mix) */
  deckSize?: number;
}

// ---------------------------------------------------------------------------------------------------
// Distance + seating (ruleset logic over seatOrder)
// ---------------------------------------------------------------------------------------------------
export function seatCount(state: GameState): number { return state.players.length; }

/** Circular distance between two seats (min of clockwise / counter-clockwise). */
export function distance(state: GameState, a: PlayerId, b: PlayerId): number {
  const n = seatCount(state);
  const d = Math.abs(a - b);
  return Math.min(d, n - d);
}

/** Sum of a numeric stat over a player's equipped cards (equip area). */
function equipSum(state: GameState, p: PlayerId, key: string): number {
  let n = 0;
  for (const e of inArea(state, p, 'equip')) n += Number(e.data[key] ?? 0);
  return n;
}
export function equipIn(state: GameState, p: PlayerId, slot: string): Entity | undefined {
  return inArea(state, p, 'equip').find((e) => e.data.slot === slot);
}

/** Attack range = base 1 + weapon range + offensive-horse range (all equipment data). */
export function attackRange(state: GameState, p: PlayerId): number {
  return 1 + equipSum(state, p, 'range') + equipSum(state, p, 'horseAtk');
}

/** Effective distance from->to = circular distance + target's defensive horse (+1马), − from's offensive
 *  horse (-1马), min 1. (+1 horse protects its owner by making them harder to reach; -1 horse extends
 *  the owner's own reach.) */
export function effDistance(state: GameState, from: PlayerId, to: PlayerId): number {
  if (from === to) return 0;
  return Math.max(1, distance(state, from, to) + equipSum(state, to, 'horseDef') - equipSum(state, from, 'horseAtk'));
}

export function inRange(state: GameState, from: PlayerId, to: PlayerId): boolean {
  if (from === to) return false;
  return effDistance(state, from, to) <= attackRange(state, from);
}

/** Seat order starting at `first` and going around (used for 濒死 rescue). */
export function orderFrom(state: GameState, first: PlayerId): PlayerId[] {
  const order = state.seatOrder;
  const i = Math.max(0, order.indexOf(first));
  return [...order.slice(i), ...order.slice(0, i)];
}

// ---------------------------------------------------------------------------------------------------
// The 濒死 field effect: a global entity that intercepts lethal *player* deaths.
// This is the whole point — "rescue" is a field effect, NOT an engine flag.
// ---------------------------------------------------------------------------------------------------
// The dying rule's BEHAVIOUR, as a named factory so a snapshot can rebuild it (persist.ts calls this).
import type { AbilityKit } from './persist.js';
registerAbility('sg:dying-rule', (_state, _self): AbilityKit => ({
  interceptors: [{
    when: (s, victim, self) => victim !== self && victim.tags.has('player'),
    intercept: (s, victim) => [{ kind: 'enterDying', entity: victim.id, order: orderFrom(s, victim.owner), allow: ['sg:tao'] }],
  }],
  triggers: [{ on: 'death', run: (s) => { checkWin(s); return []; } }],
}));

export function installDyingRule(state: GameState) {
  const rule: Entity = {
    id: 8_000_000, name: '濒死规则', owner: 0, area: 'field',
    stats: { maxHp: 1 }, tags: new Set(['rule']), data: { kind: 'rule' }, damage: 0,
  };
  markAbility(rule, 'sg:dying-rule');
  // apply the factory immediately so the live entity has behaviour too
  const kit = { interceptors: [{
    when: (s: GameState, victim: Entity, self: Entity) => victim !== self && victim.tags.has('player'),
    intercept: (s: GameState, victim: Entity) => [{ kind: 'enterDying' as const, entity: victim.id, order: orderFrom(s, victim.owner), allow: ['sg:tao'] }],
  }], triggers: [{ on: 'death', run: (s: GameState) => { checkWin(s); return []; } }] };
  rule.interceptors = kit.interceptors;
  rule.triggers = kit.triggers;
  state.entities.set(rule.id, rule);
  state.shared.field!.items.push(rule.id);
}

// ---------------------------------------------------------------------------------------------------
// Game construction
// ---------------------------------------------------------------------------------------------------
const DEFAULT_IDENTITIES: Identity[] = ['lord', 'loyalist', 'rebel', 'rebel'];

export function createSanguosha(opts: SGOpts = {}): GameState {
  const identities = opts.identities ?? DEFAULT_IDENTITIES;
  const n = identities.length;
  const deckSize = opts.deckSize ?? 12;
  const cards: Record<string, CardDef> = { ...SG_CARDS };
  const players = identities.map((ident, i) => ({
    name: `${ident === 'lord' ? '主公' : ident === 'loyalist' ? '忠臣' : '反贼'}${i + 1}`,
    heroName: `玩家${i + 1}`,
    heroStats: { maxHp: ident === 'lord' ? 5 : 4 },
    deck: [] as string[],
  }));
  const state = newGame({ cards, areas: SG_AREAS, statDefs: SG_STATS, phases: ['judge', 'draw', 'play', 'discard'], players }, opts.seed ?? 1);

  // mark heroes as players, stamp identities, and deal a mixed deck (with suits/ranks) to each
  for (let i = 0; i < n; i++) {
    const h = heroEnt(state, i);
    h.tags.add('player');
    h.data.identity = identities[i]!;
    const deck = area(state, i, 'deck');
    deck.items = [];
    const pool = ['sha', 'sha', 'sha', 'shan', 'shan', 'tao', 'sword', 'horseAtk', 'horseDef', 'duel'];
    for (let k = 0; k < deckSize; k++) {
      const key = pool[randInt(state, pool.length)]!;
      const def = cards[key]!;
      const id = 9_000_000 + i * 1000 + k;
      const card: Entity = {
        id, def: key, name: def.name, owner: i, area: 'deck',
        stats: {}, tags: new Set(), data: { kind: def.kind, suit: SUITS[randInt(state, 4)]!, rank: 1 + randInt(state, 13) }, damage: 0,
      };
      state.entities.set(id, card);
      deck.items.push(id);
    }
    // simple shuffle
    for (let a = deck.items.length - 1; a > 0; a--) { const b = randInt(state, a + 1); [deck.items[a], deck.items[b]] = [deck.items[b]!, deck.items[a]!]; }
  }

  installDyingRule(state);
  sgBeginTurn(state, 0);
  return state;
}

// ---------------------------------------------------------------------------------------------------
// Turn flow
// ---------------------------------------------------------------------------------------------------
function heroIsAlive(state: GameState, p: PlayerId): boolean {
  const h = heroEnt(state, p);
  return h.area === 'hero' && healthOfPlayer(state, p) > 0;
}
/** Next living seat after p (wrapping), or p itself if nobody else is alive. */
function nextAliveSeat(state: GameState, p: PlayerId): PlayerId {
  const n = seatCount(state);
  for (let i = 1; i <= n; i++) { const q = (p + i) % n; if (heroIsAlive(state, q)) return q; }
  return p;
}
/** Draw rule: when every player's deck is empty, the game is a draw (no reshuffle in this ruleset). */
function checkDeckDraw(state: GameState): boolean {
  if (state.over) return true;
  for (const pl of state.players) if (heroIsAlive(state, pl.id) && inArea(state, pl.id, 'deck').length > 0) return false;
  state.over = { winner: 'draw' };
  return true;
}

export function sgBeginTurn(state: GameState, p: PlayerId) {
  state.turn = { active: p, number: state.turn.number, phase: 'play' };
  // the engine's canAct() gate follows flow.actor — advance it with the turn so every seat may act
  state.flow.actor = p;
  const h = heroEnt(state, p);
  { const r = entityResource(h, 'actions'); r.max = 1; r.cur = 1; }
  applyEffects(state, [{ kind: 'draw', player: p, n: 2 }]);
  checkDeckDraw(state);
}

export function sgEndTurn(state: GameState) {
  const p = state.turn.active;
  // discard down to current hp (hand limit == hp in 三国杀)
  const hand = inArea(state, p, 'hand');
  const limit = Math.max(0, healthOfPlayer(state, p));
  const over = hand.length - limit;
  for (let i = 0; i < over; i++) resolveEffect(state, { kind: 'move', id: hand[i]!.id, to: 'graveyard' });
  const next = nextAliveSeat(state, p);
  state.turn.number += 1;
  sgBeginTurn(state, next);
}

function healthOfPlayer(state: GameState, p: PlayerId): number {
  const h = heroEnt(state, p);
  return Math.max(0, (h.stats.maxHp ?? 4) + (h.mods?.maxHp ?? 0) - (h.damage ?? 0));
}

// ---------------------------------------------------------------------------------------------------
// Judgement (判定) — RULESET code reading suit/rank from card data
// ---------------------------------------------------------------------------------------------------
export function sgJudge(state: GameState, p: PlayerId): { suit: string; rank: number; cardId: EntityId } | undefined {
  const deck = area(state, p, 'deck');
  const topId = deck.items[0];
  if (topId === undefined) return undefined;
  const card = entity(state, topId)!;
  const suit = String(card.data.suit ?? '');
  const rank = Number(card.data.rank ?? 0);
  // reveal -> move to graveyard
  resolveEffect(state, { kind: 'move', id: topId, to: 'graveyard' });
  return { suit, rank, cardId: topId };
}

// ---------------------------------------------------------------------------------------------------
// Behaviours (prefixed sg:* to avoid clashing with the default ruleset registry)
// ---------------------------------------------------------------------------------------------------
function isMyTurn(state: GameState, p: PlayerId): boolean { return state.turn.active === p; }
function hasUnlimitedSha(state: GameState, p: PlayerId): boolean {
  const w = equipIn(state, p, 'weapon');
  return !!w && !!w.data.unlimitedSha;
}

// 杀: target one player in range; they must play 闪 or take 1 damage (response window, onPass = damage)
register('sg:sha', {
  can: (state, actor, action) => {
    if (actor.area !== 'hand') return 'not in hand';
    const h = heroEnt(state, action.player);
    if (entityResource(h, 'actions').cur < 1 && !hasUnlimitedSha(state, action.player)) return 'already acted this turn';
    if (!action.target || action.target.kind === 'none') return 'need a target';
    const t = resolveTarget(state, action.target);
    if (!t || !t.tags.has('player')) return 'target must be a player';
    if (t.owner === action.player) return 'cannot 杀 yourself';
    if (!inRange(state, action.player, t.owner)) return 'out of range';
    return true;
  },
  run: (state, actor, action): ActionResult => {
    const t = resolveTarget(state, action.target!)!;
    const h = heroEnt(state, action.player);
    const fx: Effect[] = [
      { kind: 'move', id: actor.id, to: 'graveyard' },
      ...(hasUnlimitedSha(state, action.player) ? [] : [{ kind: 'spendEntityResource' as const, id: h.id, key: 'actions', n: 1 }]),
      { kind: 'openPrompt', player: t.owner, reason: `对 ${t.name} 出「植」? 否则受 1 点伤害`,
        allow: ['sg:shan'],
        onPass: [{ kind: 'damage', target: { kind: 'entity', id: t.id }, amount: 1, source: h.id }] },
    ];
    return { ok: true, effects: fx };
  },
});

// 闪: only legal as a RESPONSE inside a window
register('sg:shan', {
  can: (state, actor, action) => {
    if (actor.area !== 'hand') return 'not in hand';
    if (!(state.prompt && state.prompt.player === action.player)) return 'only in response';
    return true;
  },
  run: (_state, actor): ActionResult => ({ ok: true, effects: [{ kind: 'move', id: actor.id, to: 'graveyard' }] }),
});

// 桃: heal. In a 濒死 window it heals the dying entity; in your turn it heals your own hero.
register('sg:tao', {
  can: (state, actor, action) => {
    if (actor.area !== 'hand') return 'not in hand';
    if (state.dying) return true; // rescue window
    if (!isMyTurn(state, action.player)) return 'not your turn';
    if (healthOfPlayer(state, action.player) >= (heroEnt(state, action.player).stats.maxHp ?? 4)) return 'not wounded';
    return true;
  },
  run: (state, actor, action): ActionResult => {
    if (state.dying) {
      // rescue: bring the dying entity back to 1 hp (heal away damage down to maxHp-1)
      const d = entity(state, state.dying.entity)!;
      const maxHp = (d.stats.maxHp ?? 4) + (d.mods?.maxHp ?? 0);
      const amount = Math.max(1, (d.damage ?? 0) - (maxHp - 1));
      return { ok: true, effects: [
        { kind: 'heal', target: { kind: 'entity', id: d.id }, amount, source: actor.id },
        { kind: 'move', id: actor.id, to: 'graveyard' },
      ] };
    }
    return { ok: true, effects: [
      { kind: 'heal', target: { kind: 'entity', id: heroEnt(state, action.player).id }, amount: 1, source: actor.id },
      { kind: 'move', id: actor.id, to: 'graveyard' },
    ] };
  },
});

// 装备: move a weapon/horse from hand into the equip area, replacing any card in the same slot.
register('sg:equip', {
  can: (state, actor, action) => {
    if (actor.area !== 'hand') return 'not in hand';
    if (!isMyTurn(state, action.player)) return 'not your turn';
    if (!actor.data.slot) return 'not equipment';
    return true;
  },
  run: (state, actor, action): ActionResult => {
    const slot = String(actor.data.slot);
    const fx: Effect[] = [];
    const old = equipIn(state, action.player, slot);
    if (old) fx.push({ kind: 'move', id: old.id, to: 'graveyard' });
    fx.push({ kind: 'move', id: actor.id, to: 'equip' });
    return { ok: true, effects: fx };
  },
});

// 决斗 (duel): initiator targets another player. They alternate playing 杀; the first who cannot takes
// 1 damage from the other. Participants are stashed in state.vars so the alternating response is simple.
function duelPromptFor(state: GameState, responder: PlayerId): Effect {
  const from = state.vars['sg:duelA']!;
  return {
    kind: 'openPrompt', player: responder, reason: '决斗：出「杀」? 否则受 1 点伤害',
    allow: ['sg:duelSha'],
    onPass: [{ kind: 'damage', target: { kind: 'entity', id: heroEnt(state, responder).id }, amount: 1, source: heroEnt(state, from).id }],
    dyingOf: undefined,
  } as Effect;
}

register('sg:duel', {
  can: (state, actor, action) => {
    if (actor.area !== 'hand') return 'not in hand';
    if (!isMyTurn(state, action.player)) return 'not your turn';
    if (!action.target || action.target.kind === 'none') return 'need a target';
    const t = resolveTarget(state, action.target);
    if (!t || !t.tags.has('player') || t.owner === action.player) return 'target must be another player';
    return true;
  },
  run: (state, actor, action): ActionResult => {
    const t = resolveTarget(state, action.target!)!;
    state.vars['sg:duelA'] = action.player;   // the initiator (current source of damage on a failed defense)
    state.vars['sg:duelB'] = t.owner;         // the defender who must respond first
    return { ok: true, effects: [
      { kind: 'move', id: actor.id, to: 'graveyard' },
      duelPromptFor(state, t.owner),
    ] };
  },
});

// 决斗 response 杀: whoever responds hands the demand back to the other participant.
register('sg:duelSha', {
  can: (state, actor, action) => {
    if (actor.area !== 'hand') return 'not in hand';
    if (!(state.prompt && state.prompt.player === action.player)) return 'only in a duel window';
    return true;
  },
  run: (state, actor, action): ActionResult => {
    const a = state.vars['sg:duelA']!;
    const b = state.vars['sg:duelB']!;
    const other = action.player === a ? b : a;
    // the OTHER participant must now respond; if they fail, THEY take damage from `action.player`
    state.vars['sg:duelA'] = action.player;
    return { ok: true, effects: [
      { kind: 'move', id: actor.id, to: 'graveyard' },
      duelPromptFor(state, other),
    ] };
  },
});

// ---------------------------------------------------------------------------------------------------
// Win conditions (identity game)
// ---------------------------------------------------------------------------------------------------
export function checkWin(state: GameState): void {
  if (state.over) return;
  const alive: Record<Identity, PlayerId[]> = { lord: [], loyalist: [], rebel: [] };
  for (const pl of state.players) {
    const h = heroEnt(state, pl.id);
    if (h.area === 'hero' && healthOfPlayer(state, pl.id) > 0) alive[String(h.data.identity) as Identity].push(pl.id);
  }
  if (alive.lord.length === 0) {
    // lord dead -> rebels win (represented by the first living rebel, else 'draw')
    state.over = { winner: alive.rebel[0] ?? 'draw' };
    return;
  }
  if (alive.rebel.length === 0) {
    // all rebels dead -> lord side wins
    state.over = { winner: alive.lord[0]! };
  }
}

// Convenience: a public act() that matches the default ruleset's shape.
export function act(state: GameState, action: Action): ActionResult { return perform(state, action); }

// ---------------------------------------------------------------------------------------------------
// Shared view projection: the ONE place that decides what a seat may see. Used by the server, the
// local UI, and the replay viewer so they can never drift.
// ---------------------------------------------------------------------------------------------------
export interface SGSeatView {
  seat: number; name: string; identity: string; hp: number; maxHp: number; alive: boolean; isLord: boolean;
  equip: { uid: number; name: string; slot: string }[];
  handCount: number;
  hand: { uid: number; name: string; kind: string; suit: string; rank: number }[];
}
export interface SGView {
  turn: { active: number; number: number; phase: string };
  /** the viewing seat, or -1 for a spectator (sees no private hand, cannot act) */
  seat: number;
  /** true when this is a read-only spectator projection */
  spectator?: boolean;
  players: SGSeatView[];
  over: { winner: number | 'draw' } | null;
  prompt: { yours: boolean; player: number; reason: string; allow: string[] | null; onPassCount: number } | null;
  dying: { entity: number; seat: number } | null;
  deckCount: number;
}

export function viewOf(g: GameState, viewer: PlayerId | null): SGView {
  const spectator = viewer === null;
  // a spectator never matches any seat, so every hand is masked; prompts are never "yours"
  const seat: PlayerId = spectator ? (-1 as PlayerId) : viewer;
  const players: SGSeatView[] = g.players.map((p) => {
    const h = g.entities.get(p.hero)!;
    const hand = (p.areas.hand?.items ?? []).map((id) => g.entities.get(id)!);
    return {
      seat: p.id, name: h.name, identity: String(h.data.identity ?? ''),
      hp: Math.max(0, (h.stats.maxHp ?? 4) + (h.mods?.maxHp ?? 0) - (h.damage ?? 0)),
      maxHp: (h.stats.maxHp ?? 4) + (h.mods?.maxHp ?? 0),
      alive: h.area === 'hero', isLord: h.data.identity === 'lord',
      equip: (p.areas.equip?.items ?? []).map((id) => { const e = g.entities.get(id)!; return { uid: e.id, name: e.name, slot: String(e.data.slot ?? '') }; }),
      handCount: hand.length,
      hand: p.id === seat ? hand.map((c) => ({ uid: c.id, name: c.name, kind: String(c.data.kind ?? ''), suit: String(c.data.suit ?? ''), rank: Number(c.data.rank ?? 0) })) : [],
    };
  });
  return {
    turn: { active: g.turn.active, number: g.turn.number, phase: g.turn.phase }, seat, players,
    ...(spectator ? { spectator: true } : {}),
    over: (g.over as { winner: number | 'draw' } | undefined) ?? null,
    prompt: g.prompt ? { yours: !spectator && g.prompt.player === seat, player: g.prompt.player, reason: g.prompt.reason, allow: g.prompt.allow ?? null, onPassCount: g.prompt.onPass ? g.prompt.onPass.length : 0 } : null,
    dying: g.dying ? { entity: g.dying.entity, seat: g.entities.get(g.dying.entity)?.owner ?? -1 } : null,
    // seat views report their OWN deck count; a spectator (no seat) reports the active seat's
    deckCount: spectator
      ? (g.players[g.turn.active]?.areas.deck?.items.length ?? 0)
      : (g.players[seat]?.areas.deck?.items.length ?? 0),
  };
}

/** Spectator projection: masked hands, read-only. Convenience over viewOf(g, null). */
export function spectatorView(g: GameState): SGView { return viewOf(g, null); }

// ---------------------------------------------------------------------------------------------------
// Replay support: a self-describing 三国杀 save file (seed + actions) that the viewer can play back.
// ---------------------------------------------------------------------------------------------------
export interface SGReplayFile {
  kind: 'sanguosha-replay'; version: 1;
  seed: number;
  /** optional base snapshot (lets a replay start mid-game / from any saved moment) */
  base?: SerializedGame;
  /** ordered (seat, action) log; `end` = end-turn, otherwise a normal Action */
  actions: { seat: PlayerId; action: Action | { type: 'end' } }[];
}

// register a named factory so a replay that carries only {seed} can rebuild the start.
registerFactory('sanguosha', () => createSanguosha({ seed: 1 }));

/** Record a fresh, empty 三国杀 replay anchored at a seed (or a snapshot for mid-game start). */
export function newSGReplay(seed: number, base?: SerializedGame): SGReplayFile {
  return { kind: 'sanguosha-replay', version: 1, seed, ...(base ? { base } : {}), actions: [] };
}

/** Start a replay from the CURRENT game state (snapshot as base) — e.g. "record from here". */
export function recordFrom(state: GameState, seed = 1): SGReplayFile {
  return newSGReplay(seed, snapshot(state));
}

/** Rebuild a game from a replay file's base (or seed), then apply the logged actions in order. */
export function playReplay(file: SGReplayFile, stopAt?: number): GameState {
  let g: GameState;
  if (file.base) {
    // restore via persist (lazy import avoided: use the public restore through index is circular here,
    // so we rebuild from the factory with the same construction then re-apply — but a base snapshot is
    // exact, so we use persist.restore through a direct import below).
    g = restoreSnapshot(file.base);
  } else {
    g = createSanguosha({ seed: file.seed });
  }
  const n = stopAt === undefined ? file.actions.length : Math.min(stopAt, file.actions.length);
  for (let i = 0; i < n; i++) applyReplayAction(g, file.actions[i]!.seat, file.actions[i]!.action);
  return g;
}

/** Apply ONE logged action to a live game (used by replay AND by delta-transport clients to catch up). */
export function applyReplayAction(g: GameState, seat: PlayerId, action: Action | { type: 'end' } | { type: 'pass' }): void {
  if (action.type === 'end') { if (g.turn.active === seat) sgEndTurn(g); return; }
  if (action.type === 'pass') { if (g.prompt) passFn(g, g.prompt.player); return; }
  const ent = g.entities.get((action as Action).actor);
  const player = ent ? ent.owner : seat;
  perform(g, { ...(action as Action), player });
}
