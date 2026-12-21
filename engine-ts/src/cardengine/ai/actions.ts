// GENERIC ACTION EXPANSION — turns a game's prompt DSL (GameView.prompt.actions) into concrete intents.
// This is the SAME mapping the renderer uses when a player clicks (fire): select → uids/uid, target →
// target, payload merged. Kept free of DOM so the AI environment and the UI share one definition.
//
// Rules handled generically for every game:
//   · action without select/target            → { type, ...payload }
//   · select (hand/table/zone, min..max)       → one action per uid (choices if given), fields uid/uids/rank
//   · target (player/card/slot/seat-or-card)   → one action per target id
//   · select + target                          → Cartesian product
//   · payload (e.g. bid value)                 → merged
//   · game-specific hints (aiHints.ts)          → extra actions (Guard guess, Doudizhu combinations, …)
import type { GameView, CardView } from '../games/module.js';
import type { ActionView } from '../../presentation.js';

export interface Candidate { action: Record<string, unknown>; key: string }

function itemOf(view: GameView, uid: number): CardView | undefined {
  for (const s of view.seats) {
    for (const c of s.hand ?? []) if (c.uid === uid) return c;
    for (const z of Object.values(s.zones ?? {})) for (const c of z) if (c.uid === uid) return c;
  }
  for (const c of view.table ?? []) if (c.uid === uid) return c;
  return undefined;
}

/** Selectable uids for a `select` spec (defaults: hand; table zone = view.table; zone = own zones). */
export function selectableUids(view: GameView, sel: NonNullable<ActionView['select']>): number[] {
  if (sel.from === 'table') return (view.table ?? []).map((c) => c.uid);
  if (sel.from === 'zone') {
    const me = view.seats.find((s) => s.seat === view.you);
    return (me?.zones?.[sel.zone ?? ''] ?? []).map((c) => c.uid);
  }
  const me = view.seats.find((s) => s.seat === view.you);
  return (me?.hand ?? []).map((c) => c.uid);
}

function buildMsg(a: ActionView, payload: Record<string, unknown>, selectUids: number[], target: number | undefined, view: GameView): Record<string, unknown> {
  const msg: Record<string, unknown> = { type: a.type, ...payload };
  if (a.select) {
    msg.uids = selectUids;
    if (selectUids.length >= 1) {
      msg.uid = selectUids[0];
      const it = itemOf(view, selectUids[0]!);
      if (it?.rank !== undefined) msg.rank = it.rank;
    }
  }
  if (target !== undefined && a.target) msg.target = target;
  return msg;
}

/** Expand one prompt action into concrete intents. Multi-select (min..max > 1) is expanded as SINGLE picks
 *  (step-level; Doudizhu combinations are added by aiHints) plus, when max > 1, the "all selectable" set
 *  as a convenience candidate. */
export function expandAction(view: GameView, a: ActionView): Record<string, unknown>[] {
  const payload = (a.payload ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown>[] = [];
  if (!a.select && !a.target) { out.push(buildMsg(a, payload, [], undefined, view)); return out; }
  const sel = a.select;
  const selUids = sel ? (a.choices ?? selectableUids(view, sel)) : [];
  const targets: (number | undefined)[] = a.target
    ? (a.target.targets ?? a.target.seats ?? (a.target.kind === 'player' ? view.seats.filter((s) => s.seat !== view.you).map((s) => s.seat) : []))
    : [undefined];
  if (sel && !a.target) {
    if (sel.min === 0) out.push(buildMsg(a, payload, [], undefined, view));
    for (const u of selUids) out.push(buildMsg(a, payload, [u], undefined, view));
    const max = sel.max ?? 1;
    if (max > 1 && selUids.length > 1) out.push(buildMsg(a, payload, selUids.slice(0, max), undefined, view));
    return out;
  }
  if (!sel && a.target) {
    for (const t of targets) if (t !== undefined) out.push(buildMsg(a, payload, [], t, view));
    return out;
  }
  for (const u of selUids) {
    if (sel && sel.min === 0) out.push(buildMsg(a, payload, [], targets[0], view));
    for (const t of targets) if (t !== undefined) out.push(buildMsg(a, payload, [u], t, view));
  }
  return out;
}

export function promptActions(view: GameView): (ActionView | { type: string; label: string; needsTarget?: boolean })[] {
  return (view.prompt?.actions ?? []) as (ActionView | { type: string; label: string; needsTarget?: boolean })[];
}

export function actionKey(msg: Record<string, unknown>): string {
  const norm: Record<string, unknown> = {};
  for (const k of Object.keys(msg).sort()) if (msg[k] !== undefined) norm[k] = msg[k];
  return JSON.stringify(norm);
}

/** Dedupe candidates, keep order. */
export function dedupe(list: Candidate[]): Candidate[] {
  const seen = new Set<string>(); const out: Candidate[] = [];
  for (const c of list) { if (seen.has(c.key)) continue; seen.add(c.key); out.push(c); }
  return out;
}
