// GAME-SPECIFIC AI HINTS — the only per-game knowledge the AI layer needs (optional).
// Everything else (observation, legal actions, reward, env) is derived generically from GameView + intent.
import type { GameView } from '../games/module.js';
import type { Candidate } from './actions.js';
import type { ActionEvent } from './observation.js';
import { actionKey } from './actions.js';

export interface AiHints {
  /** extra legal candidate actions beyond the generic prompt expansion (e.g. Doudizhu combinations).
   *  `events` is the generic accepted-action history (from GameEnv.events) — lets a hint filter candidates
   *  against the last play (e.g. only moves that beat it) without adding any engine special-case. */
  extraActions?(view: GameView, generic: Candidate[], events?: ActionEvent[]): Candidate[];
  /** lightweight prior score for ranking candidates (does not have to be perfect). `events` is the
   *  generic accepted-action history (so a heuristic can avoid repeating failed asks etc.). */
  scoreAction?(view: GameView, action: Record<string, unknown>, events?: ActionEvent[]): number;
  /** asymmetric-role games (e.g. 斗地主 landlord vs farmers): map a seat to a position id so the policy can
   *  keep separate networks/heads per position. Purely optional; generic games use position 0. */
  position?(view: GameView, seat: number): number;
}

function c(action: Record<string, unknown>): Candidate { return { action, key: actionKey(action) }; }

const HINTS: Record<string, AiHints> = {
  // 斗地主: prompt only offers select min..max up to 20 cards; the generic expansion yields single cards.
  // Build the full legal move set from the hand (singles/pairs/triples/triple+kickers/straights/pair
  // straights/airplanes/four+2/bombs/rocket), filtered against the last play (from the generic event
  // history: the last non-pass play, unless the two most recent events are passes). Pass is always first
  // when responding. The engine itself only validates; hints just enumerate candidates.
  doudizhu: {
    // position id for per-position policies: 0 = landlord, 1 = farmer (public: status[0] === '地主')
    position(view, seat) {
      const s = view.seats.find((x) => x.seat === seat);
      return String(s?.status?.[0] ?? '') === '地主' ? 0 : 1;
    },
    extraActions(view, generic, events) {
      const hand = view.seats[view.you]?.hand ?? [];
      if (!hand.length) return generic;
      // bidding phase (generic prompt offers bid/bid1..bid3): keep the prompt's bid actions as-is
      if (generic.some((x) => x.action.type === 'bid' || x.action.type === 'bid1' || x.action.type === 'bid2' || x.action.type === 'bid3')) return generic;
      const val = (c: { rank?: string; name?: string; v?: number }): number => {
        if (typeof c.v === 'number' && c.v > 0) return c.v;
        const r = String(c.rank ?? c.name ?? '');
        const m: Record<string, number> = { '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, J: 11, Q: 12, K: 13, A: 14, '2': 15, '小王': 16, '大王': 17 };
        return m[r] ?? 0;
      };
      // group by rank value -> uids (ascending uid for determinism)
      const byVal = new Map<number, { uid: number; rank?: string }[]>();
      for (const c of hand) { const v = val(c); if (!v) continue; const arr = byVal.get(v) ?? []; arr.push({ uid: c.uid, rank: c.rank }); byVal.set(v, arr); }
      for (const arr of byVal.values()) arr.sort((a, b) => a.uid - b.uid);
      const ranks = [...byVal.keys()].sort((a, b) => a - b);

      // last play from events (type derived from the cards in the event)
      const evs = events ?? [];
      const isPass = (e: ActionEvent) => e.type === 'pass' || e.type === 'end' || e.items.length === 0;
      let lastPlay: { vals: number[] } | null = null;
      if (evs.length) {
        const n = evs.length;
        const lastTwoPass = n >= 2 && isPass(evs[n - 1]!) && isPass(evs[n - 2]!);
        if (!lastTwoPass) {
          for (let i = n - 1; i >= 0; i--) {
            if (evs[i]!.type === 'play' && evs[i]!.items.length) {
              lastPlay = { vals: evs[i]!.items.map((it) => val(it as { rank?: string; name?: string })).filter((v) => v > 0) };
              break;
            }
          }
        }
      }
      const classifyLast = (vals: number[]): { type: string; rank: number; len: number } => {
        const s = [...vals].sort((a, b) => a - b); const n = s.length;
        const cnt = new Map<number, number>(); for (const v of s) cnt.set(v, (cnt.get(v) ?? 0) + 1);
        const groups = [...cnt.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
        const maxC = groups[0]![1]; const rs = groups.map((x) => x[0]);
        if (n === 1) return { type: 'single', rank: s[0]!, len: 1 };
        if (n === 2 && maxC === 2) return { type: 'pair', rank: rs[0]!, len: 1 };
        if (n === 2 && s[0] === 16 && s[1] === 17) return { type: 'rocket', rank: 99, len: 1 };
        if (n === 3 && maxC === 3) return { type: 'triple', rank: rs[0]!, len: 1 };
        if (n === 4 && maxC === 4) return { type: 'bomb', rank: rs[0]!, len: 1 };
        if (n === 4 && maxC === 3) return { type: 'triple1', rank: groups[0]![0], len: 1 };
        if (n === 5 && maxC === 3 && groups[1]?.[1] === 2) return { type: 'triple2', rank: groups[0]![0], len: 1 };
        if (n >= 5 && maxC === 1 && s[n - 1]! <= 14 && s[n - 1]! - s[0]! === n - 1) return { type: 'straight', rank: s[n - 1]!, len: n };
        if (n >= 6 && n % 2 === 0 && groups.every((x) => x[1] === 2) && rs[0]! <= 14 && Math.max(...rs) - Math.min(...rs) === rs.length - 1) return { type: 'pairstraight', rank: Math.max(...rs), len: rs.length };
        const quad = groups.find((x) => x[1] === 4);
        if (quad) {
          const rest = s.filter((v) => v !== quad[0]);
          if (n === 6 && rest.length === 2) return { type: 'four2single', rank: quad[0], len: 1 };
          if (n === 8 && rest.length === 4) { const rc = new Map<number, number>(); for (const v of rest) rc.set(v, (rc.get(v) ?? 0) + 1); if (rc.size === 2 && [...rc.values()].every((x) => x === 2)) return { type: 'four2pair', rank: quad[0], len: 1 }; }
        }
        const triples = groups.filter((x) => x[1] >= 3).map((x) => x[0]).filter((t) => t <= 14).sort((a, b) => a - b);
        let best: number[] = [], run: number[] = [];
        for (const t of triples) { if (run.length && t === run[run.length - 1]! + 1) run.push(t); else run = [t]; if (run.length > best.length) best = [...run]; }
        if (best.length >= 2) {
          const core = best.length * 3; const wings = s.filter((v) => !best.includes(v));
          if (n === core) return { type: 'airplane', rank: best[best.length - 1]!, len: best.length };
          if (n === core + best.length && wings.length === best.length) return { type: 'airplane1', rank: best[best.length - 1]!, len: best.length };
          if (n === core + best.length * 2 && wings.length === best.length * 2) { const wc = new Map<number, number>(); for (const v of wings) wc.set(v, (wc.get(v) ?? 0) + 1); if ([...wc.values()].every((x) => x === 2)) return { type: 'airplane2', rank: best[best.length - 1]!, len: best.length }; }
        }
        return { type: '?', rank: 0, len: 0 };
      };
      const last = lastPlay ? classifyLast(lastPlay.vals) : null;
      const beatsLast = (type: string, rank: number, len: number): boolean => {
        if (!last || last.type === '?') return true;
        if (type === 'rocket') return last.type !== 'rocket';
        if (last.type === 'rocket') return false;
        if (type === 'bomb') return last.type !== 'bomb' || rank > last.rank;
        if (last.type === 'bomb') return false;
        return type === last.type && len === last.len && rank > last.rank;
      };

      const out: Candidate[] = [];
      const seen = new Set<string>();
      const emit = (type: string, rank: number, len: number, uids: number[]) => {
        if (!beatsLast(type, rank, len)) return;
        const key = actionKey({ type: 'play', uids: [...uids].sort((a, b) => a - b) });
        if (seen.has(key)) return; seen.add(key);
        const first = hand.find((x) => x.uid === uids[0]);
        out.push(c({ type: 'play', uids, uid: uids[0], rank: first?.rank ?? first?.name }));
      };
      const take = (v: number, n: number): number[] => (byVal.get(v) ?? []).slice(0, n).map((x) => x.uid);
      const count = (v: number): number => (byVal.get(v) ?? []).length;
      const maxRank = Math.max(...ranks);

      // pass first when there is something to beat
      if (last && last.type !== '?') out.push(c({ type: 'pass' }));

      // bombs + rocket
      for (const v of ranks) if (count(v) >= 4) emit('bomb', v, 1, take(v, 4));
      if (count(16) >= 1 && count(17) >= 1) emit('rocket', 99, 1, [...take(16, 1), ...take(17, 1)]);
      // singles / pairs / triples / triple+kickers
      for (const v of ranks) {
        emit('single', v, 1, take(v, 1));
        if (count(v) >= 2) emit('pair', v, 1, take(v, 2));
        if (count(v) >= 3) {
          emit('triple', v, 1, take(v, 3));
          for (const w of ranks) {
            if (w === v) continue;
            emit('triple1', v, 1, [...take(v, 3), ...take(w, 1)]);
            if (count(w) >= 2) emit('triple2', v, 1, [...take(v, 3), ...take(w, 2)]);
          }
        }
      }
      // straights (>=5 consecutive singles, 3..A) and pair straights (>=3 consecutive pairs)
      for (let start = 0; start < ranks.length; start++) {
        const s0 = ranks[start]!; if (s0 > 14) continue;
        // singles run
        let end = start;
        while (end + 1 < ranks.length && ranks[end + 1] === ranks[end]! + 1 && ranks[end + 1]! <= 14) end++;
        for (let e = start + 4; e <= end; e++) {
          const len = e - start + 1; const uids: number[] = [];
          for (let i = start; i <= e; i++) uids.push(...take(ranks[i]!, 1));
          emit('straight', ranks[e]!, len, uids);
        }
        // pair run
        if (count(s0) >= 2) {
          let pe = start;
          while (pe + 1 < ranks.length && ranks[pe + 1] === ranks[pe]! + 1 && ranks[pe + 1]! <= 14 && count(ranks[pe + 1]!) >= 2) pe++;
          for (let e = start + 2; e <= pe; e++) {
            const len = e - start + 1; const uids: number[] = [];
            for (let i = start; i <= e; i++) uids.push(...take(ranks[i]!, 2));
            emit('pairstraight', ranks[e]!, len, uids);
          }
        }
      }
      // airplanes (consecutive triples >=2, 3..A) with optional single/pair wings
      const tripleRanks = ranks.filter((v) => v <= 14 && count(v) >= 3);
      for (let start = 0; start < tripleRanks.length; start++) {
        for (let end = start + 1; end < tripleRanks.length; end++) {
          if (tripleRanks[end] !== tripleRanks[end - 1]! + 1) break;
          const len = end - start + 1; const seq = tripleRanks.slice(start, end + 1);
          const core: number[] = []; for (const v of seq) core.push(...take(v, 3));
          emit('airplane', seq[seq.length - 1]!, len, core);
          // wings: other ranks
          const others = ranks.filter((v) => !seq.includes(v));
          // single wings (len distinct singles, prefer lower ranks)
          const singles: number[] = []; for (const w of others) { if (singles.length < len) singles.push(...take(w, 1)); }
          if (singles.length === len) emit('airplane1', seq[seq.length - 1]!, len, [...core, ...singles]);
          // pair wings
          const pairs: number[] = []; for (const w of others) { if (count(w) >= 2 && pairs.length < len * 2) pairs.push(...take(w, 2)); }
          if (pairs.length === len * 2) emit('airplane2', seq[seq.length - 1]!, len, [...core, ...pairs]);
        }
      }
      // four + two singles / four + two pairs
      for (const v of ranks) {
        if (count(v) < 4) continue;
        const others = ranks.filter((w) => w !== v);
        // two singles (may be same rank if a pair exists)
        for (let i = 0; i < others.length; i++) for (let j = i; j < others.length; j++) {
          const a = others[i]!, b = others[j]!;
          if (a === b && count(a) < 2) continue;
          emit('four2single', v, 1, [...take(v, 4), ...take(a, 1), ...take(b, 1)]);
        }
        for (let i = 0; i < others.length; i++) for (let j = i + 1; j < others.length; j++) {
          const a = others[i]!, b = others[j]!;
          if (count(a) < 2 || count(b) < 2) continue;
          emit('four2pair', v, 1, [...take(v, 4), ...take(a, 2), ...take(b, 2)]);
        }
      }
      void maxRank;
      // fallback: if nothing generated (should not happen), keep the generic prompt expansion
      return out.length ? out : generic;
    },
    scoreAction(view, a) {
      const hand = view.seats[view.you]?.hand ?? [];
      const uids = Array.isArray(a.uids) ? a.uids as number[] : [];
      if (a.type === 'bid' || a.type === 'bid1' || a.type === 'bid2' || a.type === 'bid3') {
        const v = a.type === 'bid' ? Number((a as { value?: number }).value ?? 0) : Number(a.type.slice(3));
        return v === 3 ? 4 : v === 2 ? 3 : v === 1 ? 2 : 0;
      }
      if (a.type === 'play') {
        const cards = uids.map((u) => hand.find((cb) => cb.uid === u)).filter((x): x is NonNullable<typeof x> => !!x);
        const rankMap: Record<string, number> = { '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, J: 11, Q: 12, K: 13, A: 14, '2': 15, '小王': 16, '大王': 17 };
        const rankScore = cards.reduce((sum, cb) => sum + (rankMap[String(cb.name)] ?? 0), 0);
        return cards.length * 2 + rankScore * 0.05;
      }
      if (a.type === 'pass') return -0.5;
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
    // card value prior: keep Guard for last, prefer high-value cards; target the opponent with fewer
    // remaining cards (closer to elimination); Guard guesses 2..8 by frequency.
    scoreAction(view, a) {
      if (a.type !== 'play') return 0;
      const hand = view.seats[view.you]?.hand ?? [];
      const uid = Number(a.uid);
      const card = hand.find((x) => x.uid === uid);
      // value from the card name (TS cards carry name, not rank) or numeric rank (wasm)
      const nameVal: Record<string, number> = { '守卫': 1, '神父': 2, '男爵': 3, '侍女': 4, '王子': 5, '国王': 6, '女伯爵': 7, '公主': 8 };
      const val = Number(card?.rank ?? 0) || (nameVal[String(card?.name ?? '')] ?? 0);
      const opp = view.seats.find((s) => s.seat === Number(a.target));
      let s = val * 0.4;
      if (val === 1) { s = 1.5; const g = Number((a as { guess?: number }).guess ?? 0); if (g === 2) s += 0.6; else if (g >= 7) s -= 0.4; }
      if (val === 2) s = 2.2;
      if (val === 4) s = 2.0;
      if (val === 3) s = 2.4;
      if (val === 5) s = 1.8;
      if (val === 6) s = 2.8;
      if (val === 7) s = 3.4;
      if (val === 8) s = -5; // Princess: only if forced
      if (opp && opp.handCount <= 1) s += 0.3;
      return s;
    },
  },
  undead: {},
  // 炉石传说: `play` needs `actor` (card id) and optional target; `attack` needs a board unit + target.
  hearthstone: {
    extraActions(view, generic) {
      const out = generic.slice();
      const hand = view.seats[view.you]?.hand ?? [];
      const others = view.seats.filter((s) => s.seat !== view.you && s.alive);
      // drop prompt-only `play` candidates (no `actor`) — the rules need the card id as `actor`
      const out2: Candidate[] = out.filter((x) => !(x.action.type === 'play' && x.action.actor === undefined));
      out.length = 0; out.push(...out2);
      for (const card of hand) {
        out.push(c({ type: 'play', uid: card.uid, actor: card.uid }));
        for (const t of others) out.push(c({ type: 'play', uid: card.uid, actor: card.uid, target: { kind: 'player', id: t.seat } }));
      }
      const me = view.seats[view.you];
      const myUnits = [...(me?.zones?.['随从'] ?? []), ...(me?.zones?.['武器'] ?? [])].filter((u) => String((u as { note?: string }).note ?? '').includes('A'));
      for (const unit of myUnits) {
        for (const t of others) {
          out.push(c({ type: 'attack', actor: unit.uid, target: { kind: 'player', id: t.seat } }));
          for (const o of (t.zones?.['随从'] ?? [])) out.push(c({ type: 'attack', actor: unit.uid, target: { kind: 'entity', id: o.uid } }));
        }
      }
      return out;
    },
    // prefer playing cards we can afford (the prompt only lists affordable ones), attacking enemy
    // minions / the enemy hero, and ending only when nothing else is available; spend mana first.
    scoreAction(view, a) {
      const me = view.seats[view.you];
      const enemy = view.seats.find((s) => s.seat !== view.you);
      const myHp = Number((me?.status?.[0] ?? '').replace(/[^0-9]/g, '')) || 30;
      const enHp = Number((enemy?.status?.[0] ?? '').replace(/[^0-9]/g, '')) || 30;
      const enBoard = Object.values(enemy?.zones ?? {}).flat().length;
      if (a.type === 'attack') {
        const t = a.target as { kind?: string; id?: number } | undefined;
        if (t?.kind === 'player') return enHp <= 4 ? 50 : 6;
        return 9 + (enBoard > 0 ? 1 : 0); // kill minions first
      }
      if (a.type === 'play') {
        let s = 5;
        if ((a as { target?: { kind?: string; id?: number } }).target?.kind === 'player') {
          // direct damage/heal: prefer lethal or healing when low
          s += myHp < 12 ? 8 : 4;
          if (enHp <= 6) s += 20;
        }
        return s;
      }
      if (a.type === 'end') return -1;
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
      const want = inResponse ? String(view.prompt?.text ?? '') : '';
      for (const card of hand) {
        const kind = String(card.kind ?? '');
        const name = String(card.name ?? '');
        const shan = kind === 'shan' || name === '闪';
        const sha = kind === 'sha' || name === '杀';
        const tao = kind === 'tao' || name === '桃';
        const duel = kind === 'trick' || name === '决斗';
        if (inResponse) {
          // response window: only the requested card type is legal
          if (want === 'sg:shan' && shan) out.push(c({ type: 'act', action: { type: 'sg:shan', actor: card.uid } }));
          else if (want === 'sg:tao' && tao) out.push(c({ type: 'act', action: { type: 'sg:tao', actor: card.uid } }));
          else if (want === 'sg:duelSha' && sha) out.push(c({ type: 'act', action: { type: 'sg:duelSha', actor: card.uid } }));
          continue;
        }
        if (sha) {
          for (const t of others) out.push(c({ type: 'act', action: { type: 'sg:sha', actor: card.uid, target: { kind: 'player', id: t.seat } } }));
        } else if (tao) {
          out.push(c({ type: 'act', action: { type: 'sg:tao', actor: card.uid } }));
        } else if (duel) {
          for (const t of others) out.push(c({ type: 'act', action: { type: 'sg:duel', actor: card.uid, target: { kind: 'player', id: t.seat } } }));
        }
      }
      return out;
    },
    // scoreAction: honour response windows (prompt.text is the required card type: sg:shan / sg:tao /
    // sg:duelSha): play the matching card if we hold one, otherwise pass. In our own turn: sha/duel on
    // low-hp enemies, tao when hurt, otherwise end.
    scoreAction(view, a) {
      const act = (a as { action?: { type?: string; target?: { id?: number } } }).action;
      const me = view.seats.find((s) => s.seat === view.you);
      const myHp = Number(String(me?.status?.[0] ?? '0/1').split('/')[0]) || 1;
      const myMax = Number(String(me?.status?.[0] ?? '0/1').split('/')[1]) || 1;
      const inResponse = !!view.prompt?.yours;
      const want = inResponse ? String(view.prompt?.text ?? '') : '';
      if (inResponse) {
        if (a.type === 'pass') return 0.5;
        if (act && want && act.type === want) return 6;
        if (act && act.type === 'sg:tao' && want === 'sg:tao') return 6;
        return -3;
      }
      if (act?.type === 'sg:shan') return -1;
      if (act?.type === 'sg:tao') return myHp < myMax ? 6 : -1;
      if (act?.type === 'sg:sha' || act?.type === 'sg:duel') {
        const tid = Number(act?.target?.id ?? -1);
        const tgt = view.seats.find((s) => s.seat === tid);
        const hp = Number(String(tgt?.status?.[0] ?? '9/9').split('/')[0]) || 9;
        return 3 + (hp <= 1 ? 6 : 0);
      }
      if (a.type === 'pass') return -2;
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
      const me = view.seats.find((s) => s.seat === view.you);
      const gold = Number(String(me?.status?.[0] ?? '').replace(/[^0-9]/g, '')) || 0;
      if (a.type === 'buy') {
        const it = view.table?.find((x) => x.uid === Number(a.uid));
        const m = /(\d+)\/(\d+)/.exec(String(it?.name ?? ''));
        const atk = m ? Number(m[1]) : 1, hp = m ? Number(m[2]) : 1;
        const costM = /(\d+)/.exec(String(it?.note ?? ''));
        const cost = costM ? Number(costM[1]) : 1;
        return 5 + (atk + hp) * 0.4 - cost * 0.5 + (gold - cost >= 2 ? 1 : 0);
      }
      if (a.type === 'refresh') return gold >= 4 ? 0.5 : -2;
      if (a.type === 'ready') return gold >= 3 ? -1 : 1;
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
    // role-aware: wolves kill non-wolves (prefer villagers), seer checks others, witch heals when useful,
    // day vote targets anyone else (prefer low-index deterministic), hunter shoots when dead.
    scoreAction(view, a) {
      const role = String(view.chips?.[1] ?? '');
      const phase = String(view.chips?.[0] ?? '');
      const t = Number((a as { target?: number }).target ?? -1);
      // spread targets deterministically so self-play doesn't always pick seat 0 and stall the vote
      const spread = ((t * 7 + String(a.type ?? '').length) % 5) * 0.01;
      if (a.type === 'heal') return 4;
      if (a.type === 'pass') return -0.5;
      if (a.type === 'check') return 1.2 + spread;
      if (a.type === 'kill') return 1.5 + spread;
      if (a.type === 'poison') return role.includes('女巫') ? 1.0 + spread : -1;
      if (a.type === 'vote') return 1.1 + spread;
      if (a.type === 'shoot') return 2.0 + spread;
      void phase;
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
    // ask for ranks we hold the most copies of (closer to a book); when tied, vary the rank by position in
    // the hand so we don't keep re-asking a rank the opponent just showed they don't have.
    scoreAction(view, a, events) {
      if (a.type !== 'ask') return 0;
      const hand = view.seats[view.you]?.hand ?? [];
      const rank = String(a.rank ?? '');
      const have = hand.filter((c) => String(c.rank ?? c.name) === rank).length;
      const tgt = view.seats.find((s) => s.seat === Number(a.target));
      // a completed book (4 copies) is never askable again (the wasm keeps books in hand)
      if (have >= 4) return -10;
      let s = have * 2 + (tgt?.handCount ?? 0) * 0.05;
      // ranks with 3 copies are one ask away from a book
      if (have >= 3) s += 1.5;
      // avoid re-asking a rank we already asked in the last 2 events AND got no cards (hand didn't grow
      // with that rank): use the event history — the ask event's items are the rank asked.
      const evs = events ?? [];
      let lastAsk = -1;
      for (let i = evs.length - 1; i >= 0; i--) { if (evs[i]!.seat === view.you && evs[i]!.type === 'ask') { lastAsk = i; break; } }
      if (lastAsk >= 0) {
        const asked = String(evs[lastAsk]!.items?.[0]?.rank ?? evs[lastAsk]!.items?.[0]?.name ?? '');
        if (asked === rank) s -= 0.2;
      }
      s += (Number(a.uid) * 0.013) % 0.05;
      return s;
    },
  },
  // UNO: wild cards need a chosen colour (the renderer adds `color` in fire(); the generic expansion has
  // no colour). Add one candidate per colour for wild/wild4, preferring the colour we hold most of.
  uno: {
    extraActions(view, generic) {
      const hand = view.seats[view.you]?.hand ?? [];
      const out: Candidate[] = [];
      const colours = ['red', 'yellow', 'green', 'blue'];
      // most-held colour in hand → best default for wild
      const cnt: Record<string, number> = {};
      for (const c of hand) { const s = String(c.suit ?? ''); if (colours.includes(s)) cnt[s] = (cnt[s] ?? 0) + 1; }
      const order = [...colours].sort((a, b) => (cnt[b] ?? 0) - (cnt[a] ?? 0));
      for (const cand of generic) {
        const uid = Number(cand.action.uid);
        const card = hand.find((c) => c.uid === uid);
        const name = String(card?.name ?? card?.rank ?? '');
        if (card && (name === 'wild' || name === 'wild4' || String(card.suit) === 'wild')) {
          for (const col of order) out.push(c({ ...cand.action, color: col }));
        } else out.push(cand);
      }
      return out;
    },
    scoreAction(view, a) {
      if (a.type === 'draw') return -2;
      const hand = view.seats[view.you]?.hand ?? [];
      const card = hand.find((c) => c.uid === Number(a.uid));
      const name = String(card?.name ?? card?.rank ?? '');
      if (name === 'wild4') return 1.0;
      if (name === 'wild') return 1.4;
      if (name === 'draw2') return 3.5;
      if (name === 'skip') return 3.0;
      if (name === 'reverse') return 2.8;
      if (hand.length <= 2) return 5; // close to winning: dump anything
      const n = Number(name);
      return Number.isFinite(n) ? 1.5 + n * 0.1 : 2.5;
    },
  },
  // 德州扑克: simple hand-strength prior from the two hole cards; fold junk, raise strong hands,
  // call medium hands. (No betting model — pure card strength.)
  holdem: {
    scoreAction(view, a) {
      const hand = view.seats[view.you]?.hand ?? [];
      const rv = (r: unknown): number => { const m: Record<string, number> = { '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, J: 11, Q: 12, K: 13, A: 14 }; return m[String(r)] ?? (Number(r) || 0); };
      const a1 = hand[0], a2 = hand[1];
      let strength = 0;
      if (a1 && a2) {
        const v1 = rv(a1.rank ?? a1.name), v2 = rv(a2.rank ?? a2.name);
        const hi = Math.max(v1, v2), lo = Math.min(v1, v2);
        strength = (hi + lo) / 28; // 0..1
        if (v1 === v2) strength += 0.35; // pocket pair
        if (String(a1.suit) === String(a2.suit)) strength += 0.12;
        if (hi === 14) strength += 0.1;
      }
      if (a.type === 'fold') return strength < 0.45 ? 1.0 : -2;
      if (a.type === 'call') return 1.0 + strength;
      if (a.type === 'raise') return strength > 0.6 ? 2.0 + strength : -0.5;
      return 0;
    },
  },
  // 21点: stand on 17+, hit below 12, double on 10/11; prefer stand when the total is strong.
  blackjack: {
    scoreAction(view, a) {
      const me = view.seats.find((s) => s.seat === view.you);
      const m = /点数\s*(\d+)/.exec(String(me?.status?.join(' ') ?? ''));
      const total = m ? Number(m[1]) : 0;
      if (a.type === 'stand') return total >= 17 ? 5 : (total >= 12 ? 2.5 : -1);
      if (a.type === 'hit') return total < 12 ? 4 : (total <= 16 ? 2 : -3);
      if (a.type === 'double') return (total === 10 || total === 11) ? 4.5 : -2;
      if (a.type === 'split') return -1;
      return 0;
    },
  },
  // 五子棋 / 四子棋: immediate win and immediate block are the two things a random opponent always
  // misses; score them from the full view (cells + table pieces).
  // 五子棋: win now > block their win > extend own lines > centre proximity.
  gomoku: {
    scoreAction(view, a) {
      const slot = Number(a.target) - 1;
      if (!Number.isFinite(slot) || slot < 0 || slot >= 225) return 0;
      const s = boardScore(view, a.target as number, 15, 5, slot);
      const r = Math.floor(slot / 15), c = slot % 15;
      return s + (7 - Math.abs(r - 7)) * 0.05 + (7 - Math.abs(c - 7)) * 0.05;
    },
  },
  // 四子棋: center columns are best, then adjacency to existing discs (connect threats).
  connect4: {
    scoreAction(view, a) {
      const t = Number(a.target);
      if (!Number.isFinite(t)) return 0;
      const slot = t - 1, col = slot % 7, row = Math.floor(slot / 7);
      const centerBonus = [0.3, 1.0, 1.6, 2.0, 1.6, 1.0, 0.3][col] ?? 0;
      let adj = 0;
      const occupied = new Set<number>();
      for (const c of view.cells ?? []) { const cc = c as { slot: number | string; occupied?: number }; if (cc.occupied !== undefined) occupied.add(Number(cc.slot)); }
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const r = row + dr, c2 = col + dc;
        if (r >= 0 && r < 6 && c2 >= 0 && c2 < 7 && occupied.has(r * 7 + c2)) adj += 1;
      }
      return centerBonus + adj * 0.6;
    },
  },
  // 国际象棋: prefer captures (by piece value), centre control, and promoting/developing pieces.
  chess: {
    scoreAction(view, a) {
      const t = String(a.type ?? '');
      const me = view.seats.find((s) => s.seat === view.you);
      const myColor = String(me?.status?.[0] ?? '').includes('白') ? 'white' : 'black';
      const pieces = new Map<number, { color: string; glyph: string }>();
      for (const it of view.table ?? []) pieces.set(it.uid, { color: String((it as { color?: string }).color ?? ''), glyph: String((it as { glyph?: string }).glyph ?? it.name ?? '') });
      if (t === 'select') {
        const uid = Number(a.uid);
        const p = pieces.get(uid);
        if (!p) return 0;
        // prefer selecting pieces with moves; value-based
        return 1 + pieceValue(p.glyph) * 0.1;
      }
      if (t === 'move') {
        const slot = Number(a.target) - 1;
        const r = Math.floor(slot / 8), c = slot % 8;
        const centre = 3.5 - Math.abs(r - 3.5) - Math.abs(c - 3.5);
        // capture bonus: is there an enemy piece on the target cell?
        let cap = 0;
        for (const cell of view.cells ?? []) {
          const cc = cell as { slot: number | string; occupied?: number };
          if (Number(cc.slot) === slot && cc.occupied !== undefined) {
            const p = pieces.get(cc.occupied);
            if (p && p.color !== myColor) cap = pieceValue(p.glyph) * 1.5;
          }
        }
        return 2 + centre * 0.2 + cap;
      }
      if (t === 'cancel') return -0.5;
      return 0;
    },
  },
  // 中国象棋: prefer captures by piece value, centre/river control.
  xiangqi: {
    scoreAction(view, a) {
      const t = String(a.type ?? '');
      const pieces = new Map<number, { color: string; glyph: string }>();
      for (const it of view.table ?? []) pieces.set(it.uid, { color: String((it as { color?: string }).color ?? ''), glyph: String((it as { glyph?: string }).glyph ?? it.name ?? '') });
      if (t === 'select') {
        const p = pieces.get(Number(a.uid));
        return p ? 1 + pieceValue(p.glyph) * 0.1 : 0;
      }
      if (t === 'move') {
        const slot = Number(a.target) - 1;
        const r = Math.floor(slot / 9), c = slot % 9;
        const centre = 4 - Math.abs(r - 4.5) - Math.abs(c - 4) * 0.6;
        const me = view.seats.find((s) => s.seat === view.you);
        const myColor = String(me?.status?.[0] ?? '').includes('红') ? 'red' : 'black';
        let cap = 0;
        for (const cell of view.cells ?? []) {
          const cc = cell as { slot: number | string; occupied?: number };
          if (Number(cc.slot) === slot && cc.occupied !== undefined) {
            const p = pieces.get(cc.occupied);
            if (p && p.color !== myColor) cap = pieceValue(p.glyph) * 1.5;
          }
        }
        return 2 + centre * 0.2 + cap;
      }
      if (t === 'cancel') return -0.5;
      return 0;
    },
  },
  // 黑白棋: corners are gold, then edges; avoid squares adjacent to empty corners early.
  reversi: {
    scoreAction(view, a) {
      const slot = Number(a.target) - 1;
      if (!Number.isFinite(slot) || slot < 0 || slot >= 64) return 0;
      const r = Math.floor(slot / 8), c = slot % 8;
      const isCorner = (r === 0 || r === 7) && (c === 0 || c === 7);
      const isEdge = r === 0 || r === 7 || c === 0 || c === 7;
      if (isCorner) return 10;
      if (isEdge) return 3;
      const nearCorner = (r <= 1 || r >= 6) && (c <= 1 || c >= 6);
      return nearCorner ? 0.2 : 1.5;
    },
  },
};

/** Rough piece value by glyph (chess / xiangqi) for heuristic selection. */
function pieceValue(glyph: string): number {
  const g = String(glyph);
  const map: Record<string, number> = { '♛': 9, '♕': 9, '♜': 5, '♖': 5, '♝': 3, '♗': 3, '♞': 3, '♘': 3, '♟': 1, '♙': 1, '車': 9, '车': 9, '馬': 4, '马': 4, '砲': 4.5, '炮': 4.5, '象': 2, '相': 2, '士': 2, '仕': 2, '卒': 1, '兵': 1, '將': 100, '将': 100, '帥': 100, '帅': 100 };
  for (const k of Object.keys(map)) if (g.includes(k)) return map[k]!;
  return 1;
}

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
