// GameModule — the contract every demo game implements so ONE generic server + ONE generic UI can host
// all of them. A game is: create(seed,seats) → GameState; view(g, viewer) → a generic GameView;
// intent(g, msg, seat) → apply an action or return an error string.
//
// The generic GameView is deliberately small: seats (with hand/counters/status), a shared table area,
// a status line, an optional prompt (whose turn / what's allowed), and game-over. Every game expresses
// itself in these terms, so a single renderer + a single authoritative server serve all games.
import type { GameState, PlayerId } from '../core.js';
import type { LayoutView, ActionView } from '../../presentation.js';

/** A drawable game object (card, piece, tile, token, …). Presentation draws it according to the layout +
 *  its `shape` / `glyph` / suit-rank fields. */
export interface ItemView {
  uid: number;
  name: string;
  kind?: string;
  suit?: string;   // ♠ ♥ ♣ ♦ or colour names (UNO) (optional)
  rank?: string;   // A 2..K / piece rank (optional)
  note?: string;
  /** piece/tile glyph (e.g. 車/馬/♞/●) rendered in the tile face */
  glyph?: string;
  /** piece colour key ('black'|'white'|'red'|…) for tinting the glyph */
  color?: string;
  /** board slot key (grid areas: cell/intersection). Stable across frames so it can be selected/targeted. */
  slot?: string | number;
  /** extra per-object data available to layouts (x/y/z/pos/rotate…) */
  data?: Record<string, unknown>;
  [k: string]: unknown;
}
/** Back-compat alias: cards are just items. */
export type CardView = ItemView;

/** A clickable board position (a cell/intersection), shown by the view so EMPTY slots can be interacted with.
 *  Cells are view-only proxies: the rules state does NOT contain entities for empty slots. */
export interface CellView {
  /** stable uid (>= 0) used by prompt targets/selection; unique within the view */
  uid: number;
  /** slot key coordinates (same as Entity.slot) */
  slot: string | number;
  /** 0-based grid coordinates (row/col), when the board is a regular grid */
  row?: number;
  col?: number;
  /** the uid of the object occupying this cell, if any (for highlighting/hover) */
  occupied?: number;
  /** optional visual hint ('legal' etc.) — legal targets still come from prompt.actions */
  hint?: string;
  [k: string]: unknown;
}
export interface SeatView {
  seat: number;
  name: string;
  alive: boolean;
  /** free-form status chips, e.g. ['hp 30', 'mana 3/5', 'chips 12'] */
  status: string[];
  handCount: number;
  /** your own hand (empty for other seats / spectators) */
  hand: CardView[];
  /** public per-seat zones (played cards, equipment, …) */
  zones?: Record<string, CardView[]>;
}
export interface GameView {
  game: string;
  title: string;
  you: number;              // your seat, or -1 for spectator
  seats: SeatView[];
  /** shared/central objects (discard top, market, dealer hand, community cards, board pieces, …) */
  table: CardView[];
  /** interactive board cells (grid areas). Optional — games without grid boards omit it. Empty slots are
   *  represented ONLY here (view proxies), never in the rules state. */
  cells?: CellView[];
  /** free-form central status chips (deck count, pot, phase, …) */
  chips: string[];
  /** last action per seat from the generic event history (what they played / "过" / bid), filled in by the
   *  client so every game shows opponents' last play on the table the same way. */
  lastPlays?: { seat: number; items?: { name?: string; rank?: string; suit?: string; kind?: string }[]; text?: string }[];
  turn: { actor: number | null; step: string; round: number };
  /** an open decision for `you`: what to click. `actions` may be structured (ActionView) so a generic
   *  renderer can collect cards/targets; the simple {type,label,needsTarget} shape is still accepted.
   *  `chain` marks a sequential multi-step choice (the game issues one prompt per step): the client
   *  continues automatically and can send {type:'undo'} to retract the previous pick. */
  prompt?: { yours: boolean; text: string; actions: (ActionView | { type: string; label: string; needsTarget?: boolean })[];
    chain?: { step: number; total: number } } | null;
  /** presentation: how to lay out seats/zones (see presentation.ts). Optional — default layout if absent. */
  layout?: LayoutView;
  over?: { winner: number | 'draw'; text: string } | null;
  message?: string;
}

export interface GameModule {
  id: string;
  title: string;
  minSeats: number;
  maxSeats: number;
  /** build a fresh game for `seats` players */
  create(seed: number, seats: number): GameState;
  /** per-seat projection (viewer = null → spectator: no private hands) */
  view(g: GameState, viewer: PlayerId | null): GameView;
  /** apply an intent from `seat`; return an error string if rejected */
  intent(g: GameState, msg: Record<string, unknown>, seat: PlayerId): string | undefined;
  /** replay: a JSON-serializable action applied by the same `intent` */
  /** action kinds accepted for replay = the same as intent's msg.type */
}

const registry = new Map<string, GameModule>();
export function registerGame(m: GameModule): void { registry.set(m.id, m); }
export function getGame(id: string): GameModule | undefined { return registry.get(id); }
export function unregisterGame(id: string): void { registry.delete(id); }
export function listGames(): { id: string; title: string; minSeats: number; maxSeats: number }[] {
  return [...registry.values()].map((m) => ({ id: m.id, title: m.title, minSeats: m.minSeats, maxSeats: m.maxSeats }));
}
