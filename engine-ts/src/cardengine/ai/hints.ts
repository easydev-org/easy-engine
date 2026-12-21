// GAME-SPECIFIC AI HINTS — the only per-game knowledge the AI layer needs (optional).
// Everything else (observation, legal actions, reward, env) is derived generically from GameView + intent.
import type { GameView } from '../games/module.js';
import type { Candidate } from './actions.js';
import { actionKey } from './actions.js';

export interface AiHints {
  /** extra legal candidate actions beyond the generic prompt expansion (e.g. Doudizhu combinations) */
  extraActions?(view: GameView, generic: Candidate[]): Candidate[];
  /** lightweight prior score for ranking candidates (does not have to be perfect) */
  scoreAction?(view: GameView, action: Record<string, unknown>): number;
}

function c(action: Record<string, unknown>): Candidate { return { action, key: actionKey(action) }; }

const HINTS: Record<string, AiHints> = {
  // 斗地主: prompt only offers select min..max up to 20 cards; generic expansion yields single cards. Add
  // real combinations (pairs / triples / bombs / straights) grouped from the hand so the AI can play them.
  doudizhu: {
    extraActions(view, generic) {
      const out = generic.slice();
      const hand = view.seats[view.you]?.hand ?? [];
      const byName = new Map<string, typeof hand>();
      for (const card of hand) { const k = String(card.name); if (!byName.has(k)) byName.set(k, []); byName.get(k)!.push(card); }
      for (const [, cards] of byName) {
        for (const n of [1, 2, 3, 4]) if (cards.length >= n) out.push(c({ type: 'play', uids: cards.slice(0, n).map((x) => x.uid), uid: cards[0]!.uid, rank: cards[0]!.rank }));
      }
      return out;
    },
    scoreAction(view, a) {
      const hand = view.seats[view.you]?.hand ?? [];
      const uids = Array.isArray(a.uids) ? a.uids as number[] : [];
      if (a.type === 'bid') { const v = Number((a as { value?: number }).value ?? 0); return v === 3 ? 4 : v === 2 ? 3 : v === 1 ? 2 : 0; }
      if (a.type === 'play') {
        const cards = uids.map((u) => hand.find((cb) => cb.uid === u)).filter((x): x is NonNullable<typeof x> => !!x);
        const rankMap: Record<string, number> = { '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, J: 11, Q: 12, K: 13, A: 14, '2': 15, '小王': 16, '大王': 17 };
        const rankScore = cards.reduce((sum, cb) => sum + (rankMap[String(cb.name)] ?? 0), 0);
        return cards.length * 2 + rankScore * 0.05;
      }
      return 0;
    },
  },
  // 情书: Guard (守卫) needs a guess 2..8; generic prompt lacks it (and the TS prompt has no select,
  // just one `play` per hand card). Build (card × target × guess) candidates for both implementations.
  loveletter: {
    extraActions(view, generic) {
      const hand = view.seats[view.you]?.hand ?? [];
      const others = view.seats.filter((s) => s.seat !== view.you && s.alive);
      const out: Candidate[] = [];
      const seen = new Set<string>();
      const push = (a: Record<string, unknown>) => { const k = actionKey(a); if (!seen.has(k)) { seen.add(k); out.push(c({ ...a })); } };
      for (const card of hand) {
        const name = String(card.name ?? '');
        for (const t of others) {
          if (name === '守卫') { for (let g = 2; g <= 8; g++) push({ type: 'play', uid: card.uid, uids: [card.uid], rank: card.rank, target: t.seat, guess: g }); }
          else if (name === '公主') push({ type: 'play', uid: card.uid, uids: [card.uid], rank: card.rank, target: t.seat });
          else push({ type: 'play', uid: card.uid, uids: [card.uid], rank: card.rank, target: t.seat });
        }
      }
      for (const cand of generic) {
        // keep prompt-only fallbacks when the hand view is empty
        push(cand.action);
      }
      return out;
    },
  },
  undead: {},
  // 炉石传说: `play` needs `actor` (card id) and optional target; `attack` needs a board unit + target.
  hearthstone: {
    extraActions(view, generic) {
      const out = generic.slice();
      const hand = view.seats[view.you]?.hand ?? [];
      const others = view.seats.filter((s) => s.seat !== view.you && s.alive);
      for (const card of hand) {
        out.push(c({ type: 'play', uid: card.uid, actor: card.uid }));
        for (const t of others) out.push(c({ type: 'play', uid: card.uid, actor: card.uid, target: { kind: 'player', id: t.seat } }));
      }
      const me = view.seats[view.you];
      for (const unit of Object.values(me?.zones ?? {}).flat()) {
        for (const t of others) {
          out.push(c({ type: 'attack', actor: unit.uid, target: { kind: 'player', id: t.seat } }));
          for (const oz of Object.values(t.zones ?? {})) for (const o of oz) out.push(c({ type: 'attack', actor: unit.uid, target: { kind: 'entity', id: o.uid } }));
        }
      }
      return out;
    },
    scoreAction(view, a) {
      if (a.type === 'play') return 3;
      if (a.type === 'attack') return 4;
      if (a.type === 'end') return 0;
      return 1;
    },
  },
  // 三国杀: real action names are sg:sha / sg:shan / sg:tao / sg:duel and go through `act`. The wasm/TS
  // view has no prompt during the play phase, so candidates are built from the hand + `end` / `pass`.
  sanguosha: {
    extraActions(view, generic) {
      const out = generic.slice();
      const hand = view.seats[view.you]?.hand ?? [];
      const others = view.seats.filter((s) => s.seat !== view.you && s.alive);
      const inResponse = !!view.prompt?.yours;
      if (inResponse) out.push(c({ type: 'pass' }));
      for (const card of hand) {
        const kind = String(card.kind ?? '');
        const name = String(card.name ?? '');
        if (kind === 'sha' || name === '杀') {
          for (const t of others) out.push(c({ type: 'act', action: { type: 'sg:sha', actor: card.uid, target: { kind: 'player', id: t.seat } } }));
        } else if (kind === 'shan' || name === '闪') {
          out.push(c({ type: 'act', action: { type: 'sg:shan', actor: card.uid } }));
        } else if (kind === 'tao' || name === '桃') {
          out.push(c({ type: 'act', action: { type: 'sg:tao', actor: card.uid } }));
        } else if (kind === 'trick' || name === '决斗') {
          for (const t of others) out.push(c({ type: 'act', action: { type: 'sg:duel', actor: card.uid, target: { kind: 'player', id: t.seat } } }));
        }
      }
      return out;
    },
    scoreAction(view, a) {
      const act = (a as { action?: { type?: string } }).action;
      if (act?.type === 'sg:sha' || act?.type === 'sg:duel') return 3;
      if (a.type === 'pass') return -1;
      if (a.type === 'end') return 0;
      return 1;
    },
  },
  // 自走棋: prompt only exposes refresh/ready; add buy actions for shop cards.
  autochess: {
    extraActions(view, generic) {
      const out = generic.slice();
      for (const it of view.table ?? []) out.push(c({ type: 'buy', uid: it.uid }));
      return out;
    },
    scoreAction(view, a) {
      if (a.type === 'buy') return 2;
      if (a.type === 'refresh') return -1;
      if (a.type === 'ready') return 0;
      return 0;
    },
  },
  // 狼人杀: phase actions are implicit (witch has heal/pass beyond poison; hunter shot has no prompt).
  werewolf: {
    extraActions(view, generic) {
      const out = generic.slice();
      const me = view.seats.find((s) => s.seat === view.you);
      const others = view.seats.filter((s) => s.seat !== view.you && s.alive);
      const role = String(view.chips?.[1] ?? '');
      out.push(c({ type: 'pass' }));
      out.push(c({ type: 'heal' }));
      if (role.includes('猎人')) for (const t of others) out.push(c({ type: 'shoot', target: t.seat }));
      if (!me) return out;
      for (const t of others) {
        out.push(c({ type: 'kill', target: t.seat }));
        out.push(c({ type: 'check', target: t.seat }));
        out.push(c({ type: 'poison', target: t.seat }));
        out.push(c({ type: 'vote', target: t.seat }));
      }
      return out;
    },
    scoreAction(view, a) {
      if (a.type === 'pass' || a.type === 'heal') return -0.5;
      if (a.type === 'kill' || a.type === 'vote' || a.type === 'poison' || a.type === 'shoot') return 1;
      if (a.type === 'check') return 0.5;
      return 0;
    },
  },
  // 钓鱼: wasm prompt is select(hand)+target(player); the TS module only lists `ask` by label (no select),
  // so build the full (rank × target) candidate set from the hand here for both.
  gofish: {
    extraActions(view, generic) {
      const hand = view.seats[view.you]?.hand ?? [];
      const others = view.seats.filter((s) => s.seat !== view.you && s.alive);
      const seen = new Set<string>(); const out: Candidate[] = [];
      for (const card of hand) {
        const rank = String(card.rank ?? card.name ?? '');
        if (seen.has(rank)) continue; seen.add(rank);
        for (const t of others) out.push(c({ type: 'ask', uid: card.uid, uids: [card.uid], rank, target: t.seat }));
      }
      return out.length ? out : generic;
    },
  },
  // 五子棋 / 四子棋: immediate win and immediate block are the two things a random opponent always
  // misses; score them from the full view (cells + table pieces).
  gomoku: {
    scoreAction(view, a) {
      const slot = Number(a.target) - 1;
      if (!Number.isFinite(slot) || slot < 0 || slot >= 225) return 0;
      return boardScore(view, a.target as number, 15, 5, slot);
    },
  },
  connect4: {
    scoreAction(view, a) {
      return Number.isFinite(Number(a.target)) ? 1 : 0;
    },
  },
};

/** Build an occupancy map slot -> seat-color from the view's cells (occupied uid = 10000+slot) + table
 *  pieces (color black/white). Used by the gomoku scorer. */
function gomokuBoard(view: GameView): (string | null)[] {
  const board: (string | null)[] = new Array(225).fill(null);
  const colorByUid = new Map<number, string>();
  for (const it of view.table ?? []) colorByUid.set(it.uid, String((it as { color?: string }).color ?? ''));
  for (const cell of view.cells ?? []) {
    const occ = (cell as { occupied?: number }).occupied;
    if (occ === undefined) continue;
    board[Number((cell as { slot: number }).slot)] = colorByUid.get(occ) ?? '?';
  }
  return board;
}

function boardScore(view: GameView, target: number, size: number, need: number, slot: number): number {
  const board = gomokuBoard(view);
  const me = view.you;
  const myColor = me === 0 ? 'black' : 'white';
  const oppColor = me === 0 ? 'white' : 'black';
  const r = Math.floor(slot / size), c = slot % size;
  const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
  let score = 0;
  for (const color of [myColor, oppColor]) {
    board[slot] = color;
    let best = 0;
    for (const dir of dirs) {
      const dr = dir[0]!, dc = dir[1]!;
      let n = 1;
      for (const s of [1, -1]) {
        let rr = r + dr * s, cc = c + dc * s;
        while (rr >= 0 && rr < size && cc >= 0 && cc < size && board[rr * size + cc] === color) { n++; rr += dr * s; cc += dc * s; }
      }
      if (n > best) best = n;
    }
    board[slot] = null;
    if (best >= need) score += color === myColor ? 100 : 40; // win now, or block their win
    else if (best === need - 1) score += color === myColor ? 6 : 3;
    else score += color === myColor ? best * 0.2 : best * 0.1;
  }
  return score;
}

export function hintsFor(gameId: string): AiHints { return HINTS[gameId] ?? {}; }
