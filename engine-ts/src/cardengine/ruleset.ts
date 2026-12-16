// A ready-to-use Hearthstone-like ruleset: areas, a pluggable stat table, a card library, turn logic.
// Shows how the engine composes: stats/areas are declared as DATA (change them for a different game).
// combat (damage/heal/death) is a LIBRARY — this ruleset opts into it
import './combat.js';
import { type CardDef, type GameState, type PlayerId, type AreaDef, type StatDef } from './core.js';
import { newGame as baseNewGame, inArea, resource, entityResource } from './state.js';
import { perform, applyEffects, register } from './effects.js';

/** Default areas for a Hearthstone-like game. Limits are DATA — change or add areas freely. */
export const DEFAULT_AREAS: AreaDef[] = [
  { id: 'deck', order: 'top' },
  { id: 'hand', limit: 10, order: 'end' },
  // inPlay: true = entities here die at lethal health (state-based actions)
  { id: 'board', limit: 7, order: 'end', inPlay: true },
  { id: 'hero', inPlay: true },
  { id: 'weapon', limit: 1, inPlay: true },
  { id: 'secret', limit: 5 },
  { id: 'graveyard' },
  { id: 'exile' },
  // a GLOBAL shared area (not owned by any player) — e.g. an enchantment/field row visible to both
  { id: 'field', limit: 10, shared: true, inPlay: true },
];

/** Default turn phases (Hearthstone is effectively one main phase; 三国杀 would use more). */
export const DEFAULT_PHASES = ['main'];

/** The default stat table: attack, health (hp of maxHp), cost. A different game just swaps this list
 *  (e.g. add armor, magicAtk, resist, speed) — no engine change. */
export const DEFAULT_STATS: StatDef[] = [
  { id: 'atk', role: 'attack', default: 0 },
  { id: 'maxHp', kind: 'capacity', default: 1 },
  { id: 'hp', capOf: 'maxHp', role: 'health' },
  { id: 'cost', role: 'cost', default: 0 },
  { id: 'durability', default: 0 },
];

/** A small card library. Card stats are keyed by the stat table ids. */
export const CARDS: Record<string, CardDef> = {
  wolf:   { key: 'wolf', name: 'Wolf', kind: 'minion', stats: { cost: 1, atk: 2, maxHp: 2 } },
  guard:  { key: 'guard', name: 'Guard', kind: 'minion', stats: { cost: 2, atk: 2, maxHp: 5 } },
  golem:  { key: 'golem', name: 'Golem', kind: 'minion', stats: { cost: 4, atk: 5, maxHp: 6 } },
  dragon: { key: 'dragon', name: 'Dragon', kind: 'minion', stats: { cost: 7, atk: 8, maxHp: 8 } },
  bolt:   { key: 'bolt', name: 'Bolt', kind: 'spell', stats: { cost: 1 }, data: { dmg: 2 } },
  fire:   { key: 'fire', name: 'Fireball', kind: 'spell', stats: { cost: 4 }, data: { dmg: 6 } },
  heal:   { key: 'heal', name: 'Heal', kind: 'spell', stats: { cost: 2 }, data: { heal: 4 } },
  versatile: { key: 'versatile', name: 'Versatile', kind: 'spell', stats: { cost: 2 }, data: { branches: 2, dmg0: 2, heal1: 4 } },
  blade:  { key: 'blade', name: 'Blade', kind: 'weapon', stats: { cost: 2, atk: 3, durability: 2 } },
};

// A 'rescue' behaviour: legal only while an entity is dying (resulting from death.rescue). It heals the
// dying entity (e.g. a 桃 in 三国杀). The engine's dying state supplies the window; this is the rule.
register('rescue', {
  can: (state, actor) => (state.dying && actor.area === 'hand') ? true : 'no rescue needed',
  run: (state, actor) => {
    const d = state.dying;
    if (!d) return { ok: false, reason: 'no rescue' };
    return { ok: true, effects: [
      { kind: 'heal', target: { kind: 'entity', id: d.entity }, amount: 1, source: actor.id },
      { kind: 'move', id: actor.id, to: 'graveyard' },
    ] };
  },
});

export interface CreateGameOpts { seed?: number; deck?: string[]; heroHp?: number; stats?: StatDef[]; phases?: string[]; vars?: Record<string, number>; seatOrder?: import('./core.js').PlayerId[]; }

export function createGame(opts: CreateGameOpts = {}): GameState {
  const deckList = opts.deck ?? ['wolf','wolf','guard','guard','golem','golem','dragon','bolt','bolt','fire','heal','heal'];
  const cards: Record<string, CardDef> = {};
  for (const [k, v] of Object.entries(CARDS)) cards[k] = v;
  const heroHp = opts.heroHp ?? 30;
  const statDefs = opts.stats ?? DEFAULT_STATS;
  // find the health capacity stat to seed hero health
  // seed hero health on the CAPACITY stat (maxHp), whose value stat (hp) derives from it
  const healthId = statDefs.find((d) => d.role === 'health')?.id ?? 'hp';
  const healthCap = statDefs.find((d) => d.id === healthId)?.capOf ?? 'maxHp';
  const state = baseNewGame({
    cards,
    areas: DEFAULT_AREAS,
    statDefs,
    phases: opts.phases ?? DEFAULT_PHASES,
    ...(opts.vars ? { vars: opts.vars } : {}),
    ...(opts.seatOrder ? { seatOrder: opts.seatOrder } : {}),
    players: [
      { name: 'Player 1', heroName: 'Hero 1', heroStats: { [healthCap]: heroHp, atk: 0 }, deck: deckList },
      { name: 'Player 2', heroName: 'Hero 2', heroStats: { [healthCap]: heroHp, atk: 0 }, deck: deckList },
    ],
  }, opts.seed ?? 1);
  applyEffects(state, [{ kind: 'draw', player: 0, n: 3 }, { kind: 'draw', player: 1, n: 4 }]);
  beginTurn(state, 0);
  return state;
}

function setActionPoints(e: import('./core.js').Entity, n: number) { const r = entityResource(e, 'actions'); r.max = Math.max(r.max, n); r.cur = n; }

export function beginTurn(state: GameState, p: PlayerId) {
  state.turn = { active: p, number: state.turn.number, phase: state.phases[0] ?? 'main' };
  const pl = state.players[p]!;
  const mana = resource(state, p, 'mana');
  mana.max = Math.min(10, mana.max + 1);
  mana.cur = mana.max;
  // grant each of the player's characters its per-turn action points (data: 1 AP / turn)
  for (const m of inArea(state, p, 'board')) setActionPoints(m, 1);
  const h = state.entities.get(state.players[p]!.hero);
  if (h) setActionPoints(h, 1);
  applyEffects(state, [{ kind: 'draw', player: p, n: 1 }]);
}

export function endTurn(state: GameState) {
  const next: PlayerId = state.turn.active === 0 ? 1 : 0;
  beginTurn(state, next);
  state.turn.number += 1;
}

export { perform as act } from './effects.js';
export { inArea };
