// GENERIC OBSERVATION v5 — turn a per-seat GameView (already masked: opponent hands are absent) into a
// fixed-size numeric vector plus a schema version. One encoder for every game; no per-game code.
//
// v3 state block (OBS_BASE_DIM floats, see below) is compact and rank-aware:
//   · turn / seat / result scalars + my-seat one-hot
//   · chip hashes + numbers parsed from chip strings (pots, counts, last-play rank, …)
//   · hand rank histogram (canonical ranks 3..2, 小王, 大王 + hashed fallback buckets) + hand size
//   · own hand cards (hash of name|kind, rank, suit)
//   · shared table cards
//   · per-seat: alive, hand count, status count, zone count, numeric score, status[0] one-hot
//   · prompt summary + action type hashes
//   · HISTORY block (generic, derived from the accepted-action event log — no per-game code):
//       - last MAX_HISTORY=8 events, each encoded as: seat one-hot (6), type hash, count/10, target/64,
//         slot/225, rank histogram of the items that event played (RANK_SLOTS=20), pass flag
//       - per-seat cumulative played rank histogram (MAX_SEATS × RANK_SLOTS)
//       - global played rank histogram (RANK_SLOTS) + total events/100
//     For card games this gives "card counting" (own hand + played cards => cards still unseen); for board
//     games items are empty and the event carries the slot, so it degrades to a move history.
// Board games (cells present) get an extra spatial tensor from `boardObserve`:
//   [C=4, 15, 15] planes = [my pieces, opponent pieces, legal candidate cells, valid cells].
// Candidates are expanded generically from the prompt DSL (+ per-game hints) and encoded as:
//   CAND_FEATS=32 floats per candidate: 12 scalars ([type hash, pass/end, play-like, card count, target,
//   rank, guess/value, present, max rank, min rank, distinct ranks, slot]) + a 20-dim rank histogram of the
//   candidate's selected cards (same encoding as the hand histogram — generic action encoding) + MAX_CAND mask.
import type { GameView } from '../games/module.js';
import { actionKey, promptActions, expandAction, dedupe, type Candidate } from './actions.js';
import { hintsFor } from './hints.js';

export const OBS_VERSION = 5;
export const MAX_SEATS = 6, MAX_HAND = 20, MAX_TABLE = 24, MAX_CAND = 225; // 225 = 15×15 board cells
export const CAND_FEATS = 12 + 20; // 12 scalars + full rank histogram of the candidate's cards (20)
export const RANK_SLOTS = 20;
export const BOARD_SIZE = 15, BOARD_CHANNELS = 4;
export const MAX_HISTORY = 8;
export const EVENT_FEATS = MAX_SEATS + 1 + 1 + 1 + 1 + RANK_SLOTS + 1; // seat one-hot, type, count, target, slot, ranks, pass

const CHIP_HASHES = 4, CHIP_NUMS = 6, ACTION_HASHES = 8, STATUS_BUCKETS = 8, HAND_HASHES = 4, TABLE_HASHES = 4;
export const OBS_BASE_DIM =
  1 /* bias */ + 4 /* turn */ + 4 /* seat scalars */ + MAX_SEATS /* seat one-hot */
  + (CHIP_HASHES + 1 + CHIP_NUMS)
  + (RANK_SLOTS + 1)
  + MAX_HAND * HAND_HASHES
  + MAX_TABLE * TABLE_HASHES
  + MAX_SEATS * (5 + STATUS_BUCKETS)
  + (4 + ACTION_HASHES)
  + MAX_HISTORY * EVENT_FEATS
  + MAX_SEATS * RANK_SLOTS
  + RANK_SLOTS + 1;
export const CAND_OFFSET = OBS_BASE_DIM;
export const MASK_OFFSET = CAND_OFFSET + MAX_CAND * CAND_FEATS;
export const OBS_DIM = MASK_OFFSET + MAX_CAND;

export function hash01(s: string, seed = 1): number {
  let h = (seed ^ 0x811c9dc5) >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return ((h % 1000) / 1000);
}

const RANK_ORDER = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2', '小王', '大王'];
const RANK_VAL: Record<string, number> = { '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, J: 11, Q: 12, K: 13, A: 14, '2': 15, '小王': 16, '大王': 17 };
export function rankValue(r: unknown): number { return RANK_VAL[String(r ?? '')] ?? 0; }
function rankSlot(r: unknown): number {
  const i = RANK_ORDER.indexOf(String(r ?? ''));
  if (i >= 0) return i;
  return 15 + (Math.floor(hash01(String(r ?? ''), 61) * 1000) % 5);
}

function cardFields(c: { name?: string; rank?: string; suit?: string; kind?: string; faceDown?: boolean }): [number, number, number, number] {
  if (c.faceDown) return [0, 0, 0, 1];
  const name = String(c.name ?? ''); const rank = String(c.rank ?? ''); const suit = String(c.suit ?? '');
  return [hash01(name + '|' + String(c.kind ?? ''), 7), hash01(rank, 11), hash01(suit, 13), 1];
}

/** Slot a candidate targets on a grid board (0..224), if any. Board uids are 10000+slot; cell uids are
 *  slot+1 (chess select uses piece uid 10000+slot, moves/placements use target cell uid slot+1). */
export function candidateSlot(action: Record<string, unknown>): number | undefined {
  const t = action.target;
  if (typeof t === 'number') return t >= 10000 ? t - 10000 : t - 1;
  const uid = action.uid;
  if (typeof uid === 'number' && uid >= 10000 && uid < 10000 + BOARD_SIZE * BOARD_SIZE) return uid - 10000;
  return undefined;
}

export function isBoardView(view: GameView): boolean { return !!(view.cells && view.cells.length > 0); }

export interface BoardObs { size: number; channels: number; data: Float32Array }

const COLOR_ALIAS: Record<string, string> = { black: 'black', white: 'white', red: 'red', '黑': 'black', '白': 'white', '红': 'red' };
function normColor(s: string): string { return COLOR_ALIAS[s.trim()] ?? s.trim(); }

/** Spatial board planes for grid games: [my pieces, opponent pieces, legal candidate cells, valid cells]. */
export function boardObserve(view: GameView, candidates: Candidate[]): BoardObs {
  const S = BOARD_SIZE, C = BOARD_CHANNELS;
  const data = new Float32Array(C * S * S);
  const me = view.seats.find((s) => s.seat === view.you);
  let myColor = '';
  const firstStatus = String(me?.status?.[0] ?? '');
  for (const key of Object.keys(COLOR_ALIAS)) if (firstStatus.includes(key)) { myColor = normColor(key); break; }
  const colorByUid = new Map<number, string>();
  for (const it of view.table ?? []) colorByUid.set(it.uid, normColor(String((it as { color?: string }).color ?? '')));
  const slotRC = new Map<number, [number, number]>();
  for (const cell of view.cells ?? []) {
    const cc = cell as { slot: number | string; row?: number; col?: number; occupied?: number };
    const r = Number(cc.row ?? -1), c = Number(cc.col ?? -1);
    if (r < 0 || c < 0 || r >= S || c >= S) continue;
    const slot = Number(cc.slot);
    slotRC.set(slot, [r, c]);
    data[3 * S * S + r * S + c] = 1;
    if (cc.occupied !== undefined) {
      const col = colorByUid.get(cc.occupied) ?? '';
      const mine = myColor ? col === myColor : false;
      data[(mine ? 0 : 1) * S * S + r * S + c] = 1;
    }
  }
  for (const cand of candidates) {
    const slot = candidateSlot(cand.action);
    if (slot === undefined) continue;
    const rc = slotRC.get(slot);
    if (rc) data[2 * S * S + rc[0] * S + rc[1]] = 1;
  }
  return { size: S, channels: C, data };
}

/** One accepted action, recorded generically by GameEnv (seat + intent + the items the actor selected,
 *  looked up in the actor's pre-action view). No per-game code: every game's actions are encoded the same. */
export interface ActionEvent {
  seat: number;
  type: string;
  /** the selected items (cards/pieces) with their view fields — empty for pass/end/bid/… */
  items: { name?: string; rank?: string; suit?: string; kind?: string }[];
  target?: number;
  /** board slot the action targeted, when the action targets a cell (place/drop/move/select) */
  slot?: number;
}

/** Encode one history event into EVENT_FEATS floats (seat one-hot, type hash, count, target, slot, played
 *  rank histogram, pass flag). */
function encodeEvent(e: ActionEvent): Float32Array {
  const v = new Float32Array(EVENT_FEATS);
  let p = 0;
  for (let s = 0; s < MAX_SEATS; s++) v[p++] = s === e.seat ? 1 : 0;
  v[p++] = hash01(e.type, 53);
  v[p++] = Math.min(1, e.items.length / 10);
  v[p++] = typeof e.target === 'number' ? Math.min(1, Math.max(0, e.target) / 64) : 0;
  v[p++] = typeof e.slot === 'number' ? Math.min(1, e.slot / (BOARD_SIZE * BOARD_SIZE)) : 0;
  for (const it of e.items) { const s = rankSlot(it.rank ?? it.name); v[p + s] = Math.min(1, (v[p + s] ?? 0) + 0.25); }
  p += RANK_SLOTS;
  v[p++] = e.type === 'pass' || e.type === 'end' ? 1 : 0;
  return v;
}

/** Encode a per-seat GameView (plus its candidate list) into a fixed-length Float32Array. */
export function observe(view: GameView, candidates?: Candidate[], events?: ActionEvent[]): Float32Array {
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
  put(view.over ? (view.over.winner === view.you && view.you >= 0 ? 1 : view.over.winner === 'draw' ? 0 : view.you >= 0 ? -1 : 0) : 0);
  for (let i = 0; i < MAX_SEATS; i++) put(i === view.you ? 1 : 0);
  // chips: hashes + count + numbers parsed from the chip strings
  for (let i = 0; i < CHIP_HASHES; i++) put(hash01(String(view.chips?.[i] ?? ''), 17 + i));
  put(Math.min(1, (view.chips?.length ?? 0) / 5));
  const chipNums: number[] = [];
  for (const ch of view.chips ?? []) {
    const ms = String(ch).match(/-?\d+(\.\d+)?/g);
    if (ms) for (const m of ms) { if (chipNums.length < CHIP_NUMS) chipNums.push(Math.max(-1, Math.min(1, Number(m) / 100))); }
  }
  for (let i = 0; i < CHIP_NUMS; i++) put(chipNums[i] ?? 0);
  // own hand: rank histogram + card hashes
  const me = view.seats.find((s) => s.seat === view.you);
  const hand = me?.hand ?? [];
  const hist = new Float32Array(RANK_SLOTS);
  for (const c of hand) { const s = rankSlot(c.rank ?? c.name); hist[s] = Math.min(1, (hist[s] ?? 0) + 0.25); }
  for (let i = 0; i < RANK_SLOTS; i++) put(hist[i]!);
  put(Math.min(1, hand.length / 20));
  for (let i = 0; i < MAX_HAND; i++) {
    const f = i < hand.length ? cardFields(hand[i]!) : [0, 0, 0, 0];
    for (let k = 0; k < HAND_HASHES; k++) put(f[k]!);
  }
  // shared table
  const table = view.table ?? [];
  for (let i = 0; i < MAX_TABLE; i++) {
    const f = i < table.length ? cardFields(table[i]!) : [0, 0, 0, 0];
    for (let k = 0; k < TABLE_HASHES; k++) put(f[k]!);
  }
  // per-seat summaries
  for (let i = 0; i < MAX_SEATS; i++) {
    const s = view.seats[i];
    if (!s) { for (let k = 0; k < 5; k++) put(0); continue; }
    put(s.alive ? 1 : 0);
    put(Math.min(1, s.handCount / 20));
    put(Math.min(1, s.status.length / 5));
    const z = s.zones ? Object.values(s.zones).reduce((a, x) => a + x.length, 0) : 0;
    put(Math.min(1, z / 10));
    let num = 0;
    for (const st of s.status) { const m = /-?\d+(\.\d+)?/.exec(String(st)); if (m) num += Number(m[0]); }
    put(Math.max(-1, Math.min(1, num / 100)));
  }
  for (let i = 0; i < MAX_SEATS; i++) {
    const s = view.seats[i];
    const key = String(s?.status?.[0] ?? '');
    const b = Math.floor(hash01(key, 43) * 1000) % STATUS_BUCKETS;
    for (let k = 0; k < STATUS_BUCKETS; k++) put(s && k === b ? 1 : 0);
  }
  // prompt summary
  const actions = promptActions(view);
  put(Math.min(1, actions.length / 20));
  put(actions.some((a) => !!(a as { select?: unknown }).select) ? 1 : 0);
  put(actions.some((a) => !!(a as { target?: unknown }).target) ? 1 : 0);
  put(view.prompt?.yours ? 1 : 0);
  for (let i = 0; i < ACTION_HASHES; i++) put(hash01(String((actions[i] as { type?: string } | undefined)?.type ?? ''), 31 + i));
  // history block: recent events (padded at the front so the newest is last) + cumulative played histograms
  const evs = events ?? [];
  const recent = evs.slice(-MAX_HISTORY);
  const pad = MAX_HISTORY - recent.length;
  for (let i = 0; i < MAX_HISTORY; i++) {
    if (i < pad) { for (let k = 0; k < EVENT_FEATS; k++) put(0); continue; }
    const enc = encodeEvent(recent[i - pad]!);
    for (let k = 0; k < EVENT_FEATS; k++) put(enc[k]!);
  }
  const playedBySeat = new Float32Array(MAX_SEATS * RANK_SLOTS);
  const playedAll = new Float32Array(RANK_SLOTS);
  for (const e of evs) {
    for (const it of e.items) {
      const s = rankSlot(it.rank ?? it.name);
      if (e.seat >= 0 && e.seat < MAX_SEATS) playedBySeat[e.seat * RANK_SLOTS + s] = Math.min(1, playedBySeat[e.seat * RANK_SLOTS + s]! + 0.25);
      playedAll[s] = Math.min(1, playedAll[s]! + 0.25);
    }
  }
  for (let i = 0; i < MAX_SEATS * RANK_SLOTS; i++) put(playedBySeat[i]!);
  for (let i = 0; i < RANK_SLOTS; i++) put(playedAll[i]!);
  put(Math.min(1, evs.length / 100));
  // candidate features + mask
  const rankByUid = new Map<number, string>();
  for (const s of view.seats) {
    for (const c of s.hand ?? []) rankByUid.set(c.uid, String(c.rank ?? c.name ?? ''));
    for (const z of Object.values(s.zones ?? {})) for (const c of z) rankByUid.set(c.uid, String(c.rank ?? c.name ?? ''));
  }
  for (const c of table) rankByUid.set(c.uid, String(c.rank ?? c.name ?? ''));
  const cands = candidates ?? [];
  for (let i = 0; i < MAX_CAND; i++) {
    const c = cands[i];
    if (!c) { for (let k = 0; k < CAND_FEATS; k++) put(0); continue; }
    const a = c.action as Record<string, unknown>;
    const type = String(a.type ?? '');
    const uids = Array.isArray(a.uids) ? (a.uids as number[]) : [];
    const ranks = uids.map((u) => rankValue(rankByUid.get(u)));
    const vals = ranks.filter((v) => v > 0);
    const distinct = new Set(uids.map((u) => rankByUid.get(u) ?? u)).size;
    const slot = candidateSlot(a);
    put(hash01(type, 51));
    put(type === 'pass' || type === 'end' ? 1 : 0);
    put(type === 'play' || type === 'place' || type === 'drop' || type === 'move' || type === 'ask' || type === 'act' || type === 'bid' ? 1 : 0);
    put(Math.min(1, uids.length / 10));
    put(typeof a.target === 'number' ? Math.min(1, Math.max(0, a.target) / 64) : 0);
    put(Math.min(1, (vals[0] ?? rankValue(a.rank)) / 20));
    put(Math.min(1, Number((a as { guess?: number; value?: number }).guess ?? (a as { value?: number }).value ?? 0) / 10));
    put(1);
    put(Math.min(1, (vals.length ? Math.max(...vals) : 0) / 20));
    put(Math.min(1, (vals.length ? Math.min(...vals) : 0) / 20));
    put(Math.min(1, distinct / 10));
    put(slot !== undefined ? Math.min(1, slot / (BOARD_SIZE * BOARD_SIZE)) : 0);
    // full rank histogram of the candidate's selected cards (DouZero-style action encoding; empty for
    // non-card actions like pass/end/place)
    const candHist = new Float32Array(RANK_SLOTS);
    for (const u of uids) { const s = rankSlot(rankByUid.get(u)); candHist[s] = Math.min(1, (candHist[s] ?? 0) + 0.25); }
    for (let k = 0; k < RANK_SLOTS; k++) put(candHist[k]!);
  }
  for (let i = 0; i < MAX_CAND; i++) put(i < cands.length ? 1 : 0);
  return o;
}

/** Candidate list for a view (same expansion as GameEnv.candidates) — used by the worker. */
export function candidatesForView(view: GameView, gameId: string, events?: ActionEvent[]): Candidate[] {
  if (view.over) return [];
  const list: Candidate[] = [];
  if (view.prompt?.yours) {
    for (const a of promptActions(view)) for (const msg of expandAction(view, a as never)) list.push({ action: msg, key: actionKey(msg) });
  }
  let generic = dedupe(list);
  if (!generic.length && !view.prompt?.yours && view.turn?.actor === view.you) generic = [{ action: { type: 'end' }, key: actionKey({ type: 'end' }) }];
  const hints = hintsFor(gameId);
  if (hints.extraActions) return dedupe(hints.extraActions(view, generic, events));
  return generic;
}

/** Action mask for a candidate list: 1 = legal candidate. (All candidates came from the prompt, so 1.) */
export function maskOf(candidates: { key: string }[]): Uint8Array {
  return new Uint8Array(candidates.length).fill(1);
}
