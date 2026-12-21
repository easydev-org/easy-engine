// GENERIC ACTION EVENTS — turn an accepted intent into an ActionEvent using only the actor's pre-action
// view (no per-game code). Shared by GameEnv (observation history), the server bot runner and the browser
// local AI seats, so every AI consumer builds the same event history from the same public information.
import type { GameView } from '../games/module.js';
import type { ActionEvent } from './observation.js';
import { candidateSlot } from './observation.js';

/** Resolve the items an intent selected (uids/uid) against the actor's view, plus target and board slot. */
export function buildEvent(view: GameView | undefined, seat: number, msg: Record<string, unknown>): ActionEvent {
  const type = String(msg.type ?? '');
  const uids: number[] = Array.isArray(msg.uids) ? (msg.uids as number[]).map(Number) : [];
  if (typeof msg.uid === 'number' && !uids.includes(msg.uid)) uids.push(msg.uid);
  const items: ActionEvent['items'] = [];
  if (uids.length && view) {
    const byUid = new Map<number, ActionEvent['items'][number]>();
    for (const s of view.seats) {
      for (const c of s.hand ?? []) byUid.set(c.uid, c);
      for (const z of Object.values(s.zones ?? {})) for (const c of z) byUid.set(c.uid, c);
    }
    for (const c of view.table ?? []) byUid.set(c.uid, c);
    for (const u of uids) { const it = byUid.get(u); if (it) items.push({ name: it.name, rank: it.rank, suit: it.suit, kind: it.kind }); }
  }
  const slot = candidateSlot(msg);
  const ev: ActionEvent = { seat, type, items };
  if (typeof msg.target === 'number') ev.target = msg.target;
  if (slot !== undefined) ev.slot = slot;
  return ev;
}
