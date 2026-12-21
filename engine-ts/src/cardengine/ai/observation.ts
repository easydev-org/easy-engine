// GENERIC OBSERVATION — turn a per-seat GameView (already masked: opponent hands are absent) into a
// fixed-size numeric vector plus its schema version. One encoder for every game; no per-game code.
//
// Layout (OBS_DIM floats):
//   [0]        bias 1
//   [1..4]     turn: isMyTurn (you == actor), actorIsNull, step index (hash), round / 100
//   [5..9]     seat count, my seat index / 10, over? (0/1), winner == me (1) / winner == draw (-1) / lost (0)
//   [10..25]   chips hashes: 4 buckets hashed from the chip strings (card counts, pots, phases, colors, …)
//   [26..25+N] self hand cards: for each card (up to MAX_HAND=20): one-hot over a 52+13 hashed card id,
//              packed as 16 numeric buckets (4 per card: rank-hash, suit-hash, value/20, present)
//   [..]       table objects: up to 24 items: 4 buckets each (hash, rank-hash, suit-hash, present)
//   [..]       cells (boards): up to 225 cells: occupied? + owner-hash (2 each) — boards are small & dense
//   [..]       per-seat summary: for each of 6 seats: alive, handCount/20, status-count/5, zone count/10
//   [..]       prompt summary: number of actions / 20, has select, has target, action-types hashed (8)
import type { GameView } from '../games/module.js';

export const OBS_VERSION = 1;
export const MAX_SEATS = 6, MAX_HAND = 20, MAX_TABLE = 24, MAX_CELLS = 225;
const CARD_BUCKETS = 4, TABLE_BUCKETS = 4, CELL_BUCKETS = 2, SEAT_BUCKETS = 4, CHIP_BUCKETS = 4, ACTION_BUCKETS = 8;
export const OBS_DIM = 10 + CHIP_BUCKETS + MAX_HAND * CARD_BUCKETS + MAX_TABLE * TABLE_BUCKETS + MAX_CELLS * CELL_BUCKETS + MAX_SEATS * SEAT_BUCKETS + 4 + ACTION_BUCKETS;

export function hash01(s: string, seed = 1): number {
  let h = (seed ^ 0x811c9dc5) >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return ((h % 1000) / 1000);
}

function cardFields(c: { name?: string; rank?: string; suit?: string; kind?: string; note?: string; faceDown?: boolean }): [number, number, number, number] {
  if (c.faceDown) return [0, 0, 0, 1];
  const name = String(c.name ?? ''); const rank = String(c.rank ?? ''); const suit = String(c.suit ?? '');
  return [hash01(name + '|' + String(c.kind ?? ''), 7), hash01(rank, 11), hash01(suit, 13), 1];
}

/** Encode a per-seat GameView into a fixed-length Float32Array. */
export function observe(view: GameView): Float32Array {
  const o = new Float32Array(OBS_DIM);
  let p = 0;
  const put = (v: number) => { if (p < OBS_DIM) o[p++] = v; };
  put(1);
  const actor = view.turn?.actor ?? null;
  put(actor !== null && actor === view.you ? 1 : 0);
  put(actor === null ? 1 : 0);
  put(hash01(String(view.turn?.step ?? ''), 3));
  put(Number(view.turn?.round ?? 0) / 100);
  put(view.seats.length / 10);
  put((view.you >= 0 ? view.you : 0) / 10);
  put(view.over ? 1 : 0);
  put(view.over ? (view.over.winner === view.you && view.you >= 0 ? 1 : view.over.winner === 'draw' ? -1 : view.you >= 0 ? -1 : 0) : 0);
  for (let i = 0; i < CHIP_BUCKETS; i++) put(hash01(String(view.chips?.[i] ?? ''), 17 + i));
  // self hand (you's hand is the only full hand in the view)
  const me = view.seats.find((s) => s.seat === view.you);
  const hand = me?.hand ?? [];
  for (let i = 0; i < MAX_HAND; i++) {
    const f = i < hand.length ? cardFields(hand[i]!) : [0, 0, 0, 0];
    for (const v of f) put(v);
  }
  // shared table
  const table = view.table ?? [];
  for (let i = 0; i < MAX_TABLE; i++) {
    const f = i < table.length ? cardFields(table[i]!) : [0, 0, 0, 0];
    for (const v of f) put(v);
  }
  // board cells (grid games): occupied flag + an owner/piece fingerprint from the cell's occupant data
  const cells = view.cells ?? [];
  for (let i = 0; i < MAX_CELLS; i++) {
    const c = cells[i];
    if (!c) { put(0); put(0); continue; }
    const occ = (c as { occupied?: number }).occupied;
    const occupied = occ !== undefined ? 1 : 0;
    put(occupied);
    const hint = (c as { hint?: string; row?: number; col?: number });
    put(occupied ? hash01(String(occ) + '|' + String(hint.row) + ',' + String(hint.col), 23) : hash01(String(hint.hint ?? '') + String(c.slot), 29));
  }
  // per seat summaries
  for (let i = 0; i < MAX_SEATS; i++) {
    const s = view.seats[i];
    if (!s) { put(0); put(0); put(0); put(0); continue; }
    put(s.alive ? 1 : 0);
    put(Math.min(1, s.handCount / 20));
    put(Math.min(1, s.status.length / 5));
    const z = s.zones ? Object.values(s.zones).reduce((a, x) => a + x.length, 0) : 0;
    put(Math.min(1, z / 10));
  }
  // prompt summary
  const actions = view.prompt?.actions ?? [];
  put(Math.min(1, actions.length / 20));
  put(actions.some((a) => !!(a as { select?: unknown }).select) ? 1 : 0);
  put(actions.some((a) => !!(a as { target?: unknown }).target) ? 1 : 0);
  put(view.prompt?.yours ? 1 : 0);
  for (let i = 0; i < ACTION_BUCKETS; i++) put(hash01(String(actions[i]?.type ?? ''), 31 + i));
  return o;
}

/** Action mask for a candidate list: 1 = legal candidate. (All candidates came from the prompt, so 1.) */
export function maskOf(candidates: { key: string }[]): Uint8Array {
  return new Uint8Array(candidates.length).fill(1);
}
