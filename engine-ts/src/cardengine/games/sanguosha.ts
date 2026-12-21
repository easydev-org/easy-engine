// Game 7 — 三国杀 (wraps the existing full ruleset in cardengine/sanguosha.ts as a GameModule).
// This is the HARDEST game and its rules already exist; we simply adapt it to the generic contract so the
// one server + UI host it. (plays 杀/闪/桃/装备/决斗, distance, 濒死求桃, win conditions.)
import type { GameState, PlayerId } from '../core.js';
import { createSanguosha, viewOf, sgEndTurn } from '../sanguosha.js';
import { perform, pass } from '../effects.js';
import { registerGame, type GameModule, type GameView } from './module.js';

export const sanguoshaMod: GameModule = {
  id: 'sanguosha', title: '三国杀', minSeats: 4, maxSeats: 4,
  create(seed) {
    return createSanguosha({ seed: seed >>> 0 });
  },
  view(g, viewer): GameView {
    const v = viewOf(g, viewer);
    const you = v.seat ?? (viewer ?? -1);
    const my = v.players.find((p) => p.seat === you);
    const others = v.players.filter((p) => p.seat !== you && p.alive);
    // circular distance for 杀 range (distance ≤ 1 + attack range; this ruleset's base range is 1).
    const circ = (a: number, b: number) => { const n = v.players.length; const d = Math.abs(a - b); return Math.min(d, n - d); };
    const myRange = 1 + (my?.equip.some((e) => /剑|弩/.test(e.name)) ? 1 : 0);
    let prompt: GameView['prompt'];
    if (v.over) prompt = null;
    else if (v.prompt) {
      if (!v.prompt.yours) prompt = { yours: false, text: '等待其他玩家响应', actions: [] };
      else {
        const allow = (v.prompt.allow ?? [])[0] ?? 'sg:pass';
        const kindFor: Record<string, string> = { 'sg:shan': 'shan', 'sg:tao': 'tao', 'sg:duelSha': 'sha' };
        const wantKind = kindFor[allow] ?? '';
        const choices = (my?.hand ?? []).filter((c) => c.kind === wantKind).map((c) => c.uid);
        const label = allow === 'sg:shan' ? '出 闪' : allow === 'sg:tao' ? '出 桃' : allow === 'sg:duelSha' ? '出 杀' : allow;
        const actions: NonNullable<GameView['prompt']>['actions'] = [];
        if (choices.length) actions.push({ type: allow, label, select: { from: 'hand', min: 1, max: 1 }, choices });
        actions.push({ type: 'pass', label: '放弃' });
        prompt = { yours: true, text: allow === 'sg:tao' ? '需要桃' : allow === 'sg:shan' ? '需要闪' : '需要杀', actions };
      }
    } else if (!v.spectator && v.turn.active === you) {
      const hand = my?.hand ?? [];
      const sha = hand.filter((c) => c.kind === 'sha').map((c) => c.uid);
      const tao = hand.filter((c) => c.kind === 'tao').map((c) => c.uid);
      const duel = hand.filter((c) => c.kind === 'trick').map((c) => c.uid);
      const inRange = others.filter((p) => circ(you, p.seat) <= myRange).map((p) => p.seat);
      const allOthers = others.map((p) => p.seat);
      const actions: NonNullable<GameView['prompt']>['actions'] = [];
      if (sha.length && inRange.length) actions.push({ type: 'sg:sha', label: '杀', select: { from: 'hand', min: 1, max: 1 }, choices: sha, target: { kind: 'player', targets: inRange } });
      if (duel.length && allOthers.length) actions.push({ type: 'sg:duel', label: '决斗', select: { from: 'hand', min: 1, max: 1 }, choices: duel, target: { kind: 'player', targets: allOthers } });
      if (tao.length && my && my.hp < my.maxHp) actions.push({ type: 'sg:tao', label: '桃', select: { from: 'hand', min: 1, max: 1 }, choices: tao });
      actions.push({ type: 'end', label: '结束回合' });
      prompt = { yours: true, text: '出牌阶段', actions };
    } else prompt = null;
    const NAMES: Record<string, string> = { sha: '杀', shan: '闪', tao: '桃', sword: '青釭剑', crossbow: '诸葛连弩', horseAtk: '赤兔(-1马)', horseDef: '的卢(+1马)', duel: '决斗' };
    const ID: Record<string, string> = { lord: '主公', loyalist: '忠臣', rebel: '反贼' };
    return {
      game: 'sanguosha', title: '三国杀', you,
      seats: v.players.map((p) => ({
        seat: p.seat, name: `${ID[p.identity] ?? p.identity}${p.seat + 1}`, alive: p.alive,
        status: [`${p.hp}/${p.maxHp}`, ID[p.identity] ?? p.identity, ...(p.equip.map((e) => e.name))],
        handCount: p.handCount,
        hand: p.hand.map((c) => ({ uid: c.uid, name: NAMES[c.name] ?? c.name, kind: c.kind, suit: c.suit, rank: String(c.rank) })),
      })),
      table: [],
      chips: [`回合 ${v.turn.number}`, `阶段 ${v.turn.phase}`, `剩牌 ${v.deckCount}`],
      turn: { actor: v.turn.active, step: v.turn.phase, round: v.turn.number },
      ...(prompt ? { prompt } : {}),
      over: v.over ? { winner: v.over.winner as never, text: v.over.winner === 'draw' ? '平局' : `${v.players[v.over.winner as number]?.name} 胜` } : null,
    };
  },
  intent(g, msg, seat) {
    if (msg.type === 'end') { if (g.turn.active !== seat) return '不是你的回合'; sgEndTurn(g); return undefined; }
    if (msg.type === 'pass') { if (g.prompt && g.prompt.player === seat) { pass(g, seat); return undefined; } return 'no window'; }
    // prompt-DSL typed card actions: { type:'sg:sha'|'sg:duel', uid, target } / { type:'sg:tao'|'sg:shan'|'sg:duelSha', uid }
    if (msg.type === 'sg:sha' || msg.type === 'sg:duel') {
      const actor = Number(msg.uid); const target = Number(msg.target);
      const ent = g.entities.get(actor); if (!ent) return 'no such card';
      const r = perform(g, { type: String(msg.type), actor, player: ent.owner, target: { kind: 'player', id: target } as import('../core.js').Target });
      return r.ok ? undefined : r.reason;
    }
    if (msg.type === 'sg:tao' || msg.type === 'sg:shan' || msg.type === 'sg:duelSha') {
      const actor = Number(msg.uid);
      const ent = g.entities.get(actor); if (!ent) return 'no such card';
      const r = perform(g, { type: String(msg.type), actor, player: ent.owner });
      return r.ok ? undefined : r.reason;
    }
    if (msg.type === 'act') {
      const a = msg.action as { type: string; actor: number; target?: import('../core.js').Target; choice?: number };
      const ent = g.entities.get(a.actor); if (!ent) return 'no such card';
      const r = perform(g, { type: a.type, actor: a.actor, player: ent.owner, ...(a.target ? { target: a.target } : {}), ...(a.choice !== undefined ? { choice: a.choice } : {}) });
      return r.ok ? undefined : r.reason;
    }
    return 'unknown';
  },
};
registerGame(sanguoshaMod);
