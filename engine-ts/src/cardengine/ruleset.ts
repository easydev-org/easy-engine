// A ready-to-use Hearthstone-like ruleset: areas, a card library, turn logic, and helpers. Builds on
// the generic engine (predicate behaviours/effects); shows how areas and actions compose without any
// per-entity action fields or an `onboard` flag.
import { type CardDef, type GameState, type PlayerId, type AreaDef } from './core.js';
import { newGame as baseNewGame, area, inArea, entity } from './state.js';
import { perform, applyEffects } from './effects.js';

/** Default areas for a Hearthstone-like game. Limits are DATA — change or add areas freely. */
export const DEFAULT_AREAS: AreaDef[] = [
  { id: 'deck', order: 'top' },
  { id: 'hand', limit: 10, order: 'end' },
  { id: 'board', limit: 7, order: 'end' },
  { id: 'hero' },
  { id: 'weapon', limit: 1 },
  { id: 'secret', limit: 5 },
  { id: 'graveyard' },
  { id: 'exile' },
];

/** A small card library. Cards declare NO action list — capability comes from area + behaviour predicates.
 *  `kind` is a free-form tag the ruleset reads; `data` carries behaviour params (dmg/heal/summon/…). */
export const CARDS: Record<string, CardDef> = {
  wolf:    { key: 'wolf', name: 'Wolf', cost: 1, kind: 'minion', atk: 2, hp: 2 },
  guard:   { key: 'guard', name: 'Guard', cost: 2, kind: 'minion', atk: 2, hp: 5 },
  golem:   { key: 'golem', name: 'Golem', cost: 4, kind: 'minion', atk: 5, hp: 6 },
  dragon:  { key: 'dragon', name: 'Dragon', cost: 7, kind: 'minion', atk: 8, hp: 8 },
  bolt:    { key: 'bolt', name: 'Bolt', cost: 1, kind: 'spell', data: { dmg: 2 } },
  fire:    { key: 'fire', name: 'Fireball', cost: 4, kind: 'spell', data: { dmg: 6 } },
  heal:    { key: 'heal', name: 'Heal', cost: 2, kind: 'spell', data: { heal: 4 } },
  versatile: { key: 'versatile', name: 'Versatile', cost: 2, kind: 'spell', data: { branches: 2, dmg0: 2, heal1: 4 } },
  blade:   { key: 'blade', name: 'Blade', cost: 2, kind: 'weapon', atk: 3, durability: 2 },
};

export interface CreateGameOpts { seed?: number; deck?: string[]; heroHp?: number; }

/** Create a standard two-player game. Decks default to a fixed list (shuffled deterministically). */
export function createGame(opts: CreateGameOpts = {}): GameState {
  const deckList = opts.deck ?? ['wolf','wolf','guard','guard','golem','golem','dragon','bolt','bolt','fire','heal','heal'];
  const cards: Record<string, CardDef> = {};
  for (const [k, v] of Object.entries(CARDS)) cards[k] = v;
  const state = baseNewGame({
    cards,
    areas: DEFAULT_AREAS,
    players: [
      { name: 'Player 1', heroName: 'Hero 1', heroHp: opts.heroHp ?? 30, deck: deckList },
      { name: 'Player 2', heroName: 'Hero 2', heroHp: opts.heroHp ?? 30, deck: deckList },
    ],
  }, opts.seed ?? 1);
  // starting hands (3 for first, 4 for second), then the first turn begins
  applyEffects(state, [{ kind: 'draw', player: 0, n: 3 }, { kind: 'draw', player: 1, n: 4 }]);
  beginTurn(state, 0);
  return state;
}

/** Start a player's turn: gain a mana crystal, refill, un-exhaust their board + hero, draw one. */
export function beginTurn(state: GameState, p: PlayerId) {
  state.turn = { active: p, number: state.turn.number };
  const pl = state.players[p]!;
  pl.maxMana = Math.min(10, pl.maxMana + 1);
  pl.mana = pl.maxMana;
  for (const m of inArea(state, p, 'board')) m.exhausted = false;
  const h = state.entities.get(state.players[p]!.hero);
  if (h) h.exhausted = false;
  applyEffects(state, [{ kind: 'draw', player: p, n: 1 }]);
}

/** End the current player's turn and begin the opponent's. */
export function endTurn(state: GameState) {
  const next: PlayerId = state.turn.active === 0 ? 1 : 0;
  beginTurn(state, next);
  state.turn.number += 1;
}

/** Issue an action through the engine; effects are applied on success. */
export { perform as act } from './effects.js';

export { area, inArea };
