// GameEnv — the ONE environment interface every game exposes to AI: random bots, heuristic bots, search
// (MCTS/minimax) and RL training all drive the same `reset / observe / candidates / step` loop.
//
// A game is FX-seat views: `view(g, seat)` is the masked observation for the agent to move; actions come
// from the prompt DSL (generic) + optional per-game hints; `intent(g, msg, seat)` applies and validates.
// A GameEnv wraps a GameModule + a private GameState; clone() is used by search bots that need branching.
import type { GameState, PlayerId } from '../core.js';
import type { GameModule, GameView } from '../games/module.js';
import { serialize, deserialize } from '../persist.js';
import { expandAction, promptActions, actionKey, dedupe, type Candidate } from './actions.js';
import { hintsFor } from './hints.js';
import { observe, candidateSlot, OBS_DIM, OBS_VERSION, type ActionEvent } from './observation.js';

export interface StepResult {
  /** agent index (game seat id) that must act next, or null if done */
  agent: PlayerId | null;
  done: boolean;
  /** per-seat reward (only meaningful when done; 0 otherwise) */
  rewards: number[];
  /** whether the action was accepted by the game rules */
  ok: boolean;
  error?: string;
}

export interface GameEnvOpts {
  seed?: number;
  seats?: number;
  /** use TS modules (true) or whatever GameModule is passed in; the env only needs create/view/intent */
  /** when true, clone() uses JSON snapshots (TS rules); wasm modules are re-created from seed+log instead */
  stateful?: boolean;
}

export class GameEnv {
  readonly mod: GameModule;
  readonly seed: number;
  readonly seats: number;
  g: GameState;
  log: { seat: number; msg: Record<string, unknown> }[] = [];
  /** generic accepted-action history (seat, type, selected items from the actor's view, target, slot) */
  events: ActionEvent[] = [];
  private cloneHint: boolean;
  /** per-state view cache (views are pure functions of the state; invalidated on every accepted intent) */
  private viewCache = new Map<PlayerId, GameView>();

  constructor(mod: GameModule, opts: GameEnvOpts = {}) {
    this.mod = mod;
    this.seed = (opts.seed ?? 1) >>> 0;
    this.seats = Math.max(mod.minSeats, Math.min(mod.maxSeats, opts.seats ?? mod.minSeats));
    this.g = mod.create(this.seed, this.seats);
    this.cloneHint = opts.stateful ?? true;
  }

  /** Identity of the seat that must act now, or null (over / also non-turn actors like werewolf phases). */
  currentActor(view?: GameView): PlayerId | null {
    const v = view ?? this.view(0);
    if (v.over) return null;
    if (typeof v.turn?.actor === 'number') return v.turn.actor;
    return null;
  }

  /** Seats that currently have a prompt ("yours") — handles simultaneous / multi-actor phases (werewolf). */
  actors(): PlayerId[] {
    // Fast path: turn-based games have a single acting seat. Ask the game who is to move (view of that seat
    // only — views are cached and wasm views are expensive to build/parse), and only scan the other seats
    // for simultaneous/multi-actor phases (werewolf night/vote) when the actor has no prompt or none exists.
    const probe = this.view(0);
    if (probe.over) return [];
    const actor = typeof probe.turn?.actor === 'number' ? probe.turn.actor : null;
    if (actor !== null && actor >= 0 && actor < this.seats) {
      const av = this.view(actor);
      if (av.prompt?.yours) return [actor];
      // no prompt on the turn actor: might be a simultaneous phase (werewolf: prompt.yours on role seats)
      const out: PlayerId[] = [];
      for (let s = 0; s < this.seats; s++) { const v = this.view(s); if (!v.over && v.prompt?.yours) out.push(s); }
      if (out.length) return out;
      // implicit-turn game (e.g. Sanguosha play phase has no prompt): the turn actor can still act
      return [actor];
    }
    // no turn actor (werewolf phases use turn.actor = null): scan seats that have a prompt
    const out: PlayerId[] = [];
    for (let s = 0; s < this.seats; s++) { const v = this.view(s); if (!v.over && v.prompt?.yours) out.push(s); }
    return out;
  }

  view(seat: PlayerId): GameView {
    let v = this.viewCache.get(seat);
    if (!v) { v = this.mod.view(this.g, seat); this.viewCache.set(seat, v); }
    return v;
  }
  /** Masked observation vector for `seat` (includes the candidate feature block + mask for its current candidates). */
  observe(seat: PlayerId, cands?: Candidate[]): Float32Array { return observe(this.view(seat), cands ?? this.candidates(seat), this.events); }
  get obsDim(): number { return OBS_DIM; }

  /** All legal candidate actions for `seat` (from its prompt + hints). */
  candidates(seat: PlayerId): Candidate[] {
    const v = this.view(seat);
    if (v.over) return [];
    const list: Candidate[] = [];
    if (v.prompt?.yours) {
      for (const a of promptActions(v)) {
        for (const msg of expandAction(v, a as never)) list.push({ action: msg, key: actionKey(msg) });
      }
    }
    let generic = dedupe(list);
    // implicit turn: no prompt DSL but this seat is the turn actor -> the generic "end turn" action
    if (!generic.length && !v.prompt?.yours && v.turn?.actor === seat) generic = [{ action: { type: 'end' }, key: actionKey({ type: 'end' }) }];
    const hints = hintsFor(this.mod.id);
    if (hints.extraActions) return dedupe(hints.extraActions(v, generic, this.events));
    return generic;
  }

  /** Apply an intent for `seat`; returns ok/error and the next state info. */
  step(seat: PlayerId, action: Record<string, unknown> | number): StepResult {
    let msg: Record<string, unknown>;
    if (typeof action === 'number') {
      const cands = this.candidates(seat);
      if (action < 0 || action >= cands.length) return { agent: this.currentActor(), done: !!this.view(0).over, rewards: this.rewards(), ok: false, error: 'bad action index' };
      msg = cands[action]!.action;
    } else msg = action;
    const ev = this.eventOf(seat, msg);
    const err = this.mod.intent(this.g, msg, seat);
    if (err) return { agent: this.currentActor(), done: !!this.view(0).over, rewards: this.rewards(), ok: false, error: err };
    this.log.push({ seat, msg });
    this.events.push(ev);
    this.viewCache.clear();
    const done = !!this.view(0).over;
    return { agent: done ? null : this.currentActor(), done, rewards: this.rewards(), ok: true };
  }

  /** Build the generic ActionEvent for an accepted intent: resolve the intent's selected uids (and table
   *  uid) against the actor's pre-action view to get their name/rank/suit/kind. Pure lookup — no per-game
   *  knowledge; actions without uids (pass/end/bid/drop/place/…) still record seat/type/target/slot. */
  private eventOf(seat: PlayerId, msg: Record<string, unknown>): ActionEvent {
    const type = String(msg.type ?? '');
    const uids: number[] = Array.isArray(msg.uids) ? (msg.uids as number[]).map(Number) : [];
    if (typeof msg.uid === 'number' && !uids.includes(msg.uid)) uids.push(msg.uid);
    const items: ActionEvent['items'] = [];
    if (uids.length) {
      const byUid = new Map<number, ActionEvent['items'][number]>();
      try {
        const v = this.view(seat);
        for (const s of v.seats) {
          for (const c of s.hand ?? []) byUid.set(c.uid, c);
          for (const z of Object.values(s.zones ?? {})) for (const c of z) byUid.set(c.uid, c);
        }
        for (const c of v.table ?? []) byUid.set(c.uid, c);
      } catch { /* view unavailable: still record the event without item details */ }
      for (const u of uids) { const it = byUid.get(u); if (it) items.push({ name: it.name, rank: it.rank, suit: it.suit, kind: it.kind }); }
    }
    const slot = candidateSlot(msg);
    const ev: ActionEvent = { seat, type, items };
    if (typeof msg.target === 'number') ev.target = msg.target;
    if (slot !== undefined) ev.slot = slot;
    return ev;
  }

  /** Rewards per seat at the end: +1 winner, -1 losers, 0 draw; all 0 while running. */
  rewards(): number[] {
    const v = this.view(0);
    const r = new Array(this.seats).fill(0);
    if (!v.over) return r;
    const w = v.over.winner;
    // winner must be a real seat; 'draw' or negative sentinels (wasm packs use -1/-2 for draws) -> 0
    if (typeof w !== 'number' || w < 0 || w >= this.seats) return r;
    for (let s = 0; s < this.seats; s++) r[s] = s === w ? 1 : -1;
    return r;
  }

  done(): boolean { return !!this.view(0).over; }

  /** Branch a copy of the env (search bots). TS modules: JSON snapshot/restore. Fallback: replay log. */
  clone(): GameEnv {
    if (this.cloneHint) {
      let g: GameState | undefined;
      try { g = deserialize(serialize(this.g)); } catch { g = undefined; }
      if (g) {
        const e = new GameEnv(this.mod, { seed: this.seed, seats: this.seats, stateful: true });
        e.g = g; e.log = this.log.slice(); e.events = this.events.slice();
        return e;
      }
    }
    const e = new GameEnv(this.mod, { seed: this.seed, seats: this.seats, stateful: false });
    for (const { seat, msg } of this.log) this.mod.intent(e.g, msg, seat);
    e.log = this.log.slice();
    e.events = this.events.slice();
    return e;
  }

  /** JSON-safe observation descriptor for policy packs / trainers. */
  static schema(): { obsVersion: number; obsDim: number } { return { obsVersion: OBS_VERSION, obsDim: OBS_DIM }; }
}
