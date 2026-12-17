// Presentation layer — how a game is DRAWN, kept separate from how it is PLAYED.
//
// A game's logic (create/view/intent, usually a .wasm pack) only produces the abstract GameView. The
// presentation data below tells the generic renderer how to lay that view out:
//   · layout: seats shape (line/ring/duel/grid) + where each zone goes and how it flows (fan/row/grid/slot/stack)
//   · actions: structured prompts (select cards / pick a target / plain button) so a generic PromptBar can
//     build the intent without any per-game UI code.
//
// Two tiers of games share this one contract:
//   1. SIMPLE PROTOTYPE — define a game + a layout object (this file / a pack's meta). The generic renderer
//      draws a playable table automatically. No frontend code.
//   2. POLISHED GAME — register a custom renderer for the game id (renderer.ts: registerRenderer). It can
//      draw anything it likes, but still reads the SAME GameView + actions and sends the SAME intents.
// Games without a custom renderer fall back to the generic renderer.

export type SeatLayoutKind = 'line' | 'ring' | 'duel' | 'grid';
export type ZoneLayoutKind = 'fan' | 'row' | 'grid' | 'slot' | 'stack';
export type Anchor = 'top' | 'center' | 'bottom' | 'left' | 'right';

export interface ZoneLayout {
  /** where the zone's cards are placed relative to the table */
  anchor?: Anchor;
  layout?: ZoneLayoutKind;
  /** grid columns (layout: 'grid') */
  cols?: number;
  /** cards sorted by this numeric field on the card (e.g. 'pos' for a positional board) */
  orderedBy?: string;
  /** hide the card faces (deck / opponent hand) */
  faceDown?: boolean;
}

export interface LayoutView {
  seats?: { layout?: SeatLayoutKind; cols?: number };
  zones?: Record<string, ZoneLayout>;
  /** 'table' zone falls back to view.table; 'hand' / per-seat zones map to SeatView.hand / SeatView.zones */
}

/** What a prompt action means, structurally, so a generic renderer can collect the right input. */
export interface ActionView {
  type: string;
  label: string;
  /** which region source the `select` picks from; 'cell' selects a board cell UID from view.cells (e.g. a
   *  piece in a grid area addressed by cell uid), so grids can use the same select/target flow. */
  /** collect cards from a zone before sending (e.g. play 1..20 cards from your hand) */
  select?: { from: 'hand' | 'table' | 'zone'; zone?: string; min?: number; max?: number };
  /** pick ONE target. `targets` is the AUTHORITATIVE set of legal target ids (seats for kind 'player',
   *  card uids otherwise) computed by the game — only these should be highlighted/selectable. If omitted,
   *  the client falls back to kind-based heuristics (all seats / all cards).
   *  Sequential multi-step choices (e.g. "pick a murloc, then a beast, then a dragon") are NOT expressed
   *  here: the game state machine issues one prompt per step (with prompt.chain) and the client continues
   *  automatically; a pick can be retracted via the chain's undo (the game reverts to the previous step). */
  /** `kind` 'slot' targets a board cell (uid from view.cells, which may be EMPTY) — the resolved slot is
   *  sent to the game; 'player' targets seats; 'card' targets item uids; 'seat-or-card' targets either. */
  target?: { kind: 'player' | 'card' | 'seat-or-card' | 'slot'; seats?: number[]; targets?: number[] };
  /** legal choices for `select` (uids, optional) — only these cards are highlighted as selectable */
  choices?: number[];
  /** static payload merged into the intent (e.g. {value: 3} for a bid) */
  payload?: Record<string, unknown>;
  /** when true, clicking a selectable item fires this action immediately (no confirm button) —
   *  used for two-step flows like chess/xiangqi: step 1 select a piece, step 2 pick a destination slot. */
  immediate?: boolean;
}

export interface Presentation {
  layout?: LayoutView;
}

/** The built-in layouts for the 10 games (pure data — this is the "DSL" a prototype game supplies). */
export const GAME_LAYOUTS: Record<string, LayoutView> = {
  blackjack: {
    seats: { layout: 'line' },
    zones: { dealer: { anchor: 'top', layout: 'row' }, hand: { anchor: 'bottom', layout: 'fan' } },
  },
  uno: {
    seats: { layout: 'ring' },
    zones: { table: { anchor: 'center', layout: 'stack' }, hand: { anchor: 'bottom', layout: 'fan' } },
  },
  gofish: {
    seats: { layout: 'ring' },
    zones: { hand: { anchor: 'bottom', layout: 'fan' } },
  },
  loveletter: {
    seats: { layout: 'duel' },
    zones: { table: { anchor: 'center', layout: 'row' }, hand: { anchor: 'bottom', layout: 'fan' } },
  },
  doudizhu: {
    seats: { layout: 'line' },
    zones: { table: { anchor: 'center', layout: 'row' }, hand: { anchor: 'bottom', layout: 'fan' } },
  },
  holdem: {
    seats: { layout: 'ring' },
    zones: { table: { anchor: 'center', layout: 'row' }, hand: { anchor: 'bottom', layout: 'fan' } },
  },
  werewolf: {
    seats: { layout: 'ring' },
    zones: { hand: { anchor: 'bottom', layout: 'row' } },
  },
  autochess: {
    seats: { layout: 'grid', cols: 2 },
    zones: { '战场': { anchor: 'center', layout: 'grid', cols: 7, orderedBy: 'pos' } },
  },
  hearthstone: {
    seats: { layout: 'duel' },
    zones: { '随从': { anchor: 'center', layout: 'row' }, hand: { anchor: 'bottom', layout: 'fan' } },
  },
  sanguosha: {
    seats: { layout: 'ring' },
    zones: { hand: { anchor: 'bottom', layout: 'fan' } },
  },
};

/** Look up a game's layout (falls back to a sensible default: line seats + bottom hand + center table). */
export function layoutFor(gameId: string, fallback?: LayoutView): LayoutView {
  return GAME_LAYOUTS[gameId] ?? fallback ?? { seats: { layout: 'line' }, zones: { hand: { anchor: 'bottom', layout: 'fan' }, table: { anchor: 'center', layout: 'row' } } };
}

/** Validate a layout object (used for layout supplied in a pack's meta / a custom renderer). */
export function isLayout(v: unknown): v is LayoutView {
  if (v === null || typeof v !== 'object') return false;
  const l = v as LayoutView;
  if (l.seats && l.seats.layout && !['line', 'ring', 'duel', 'grid'].includes(l.seats.layout)) return false;
  if (l.zones && typeof l.zones === 'object') {
    for (const z of Object.values(l.zones)) {
      if (z.layout && !['fan', 'row', 'grid', 'slot', 'stack'].includes(z.layout)) return false;
    }
  }
  return true;
}
