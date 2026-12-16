import { registerGame } from './module.js';
import { buildGame } from './lib.js';
import { randInt } from '../state.js';
const ROLES = ['狼人', '狼人', '村民', '村民', '预言家'];
function assignRoles(g, seats) {
    const roles = ROLES.slice(0, seats);
    // shuffle roles
    for (let i = roles.length - 1; i > 0; i--) {
        const j = randInt(g, i + 1);
        [roles[i], roles[j]] = [roles[j], roles[i]];
    }
    for (let i = 0; i < seats; i++)
        g.vars[`role${i}`] = 0; // store role index? use vars as numbers won't hold strings
    for (let i = 0; i < seats; i++) {
        g.entities.set(1000 + i, { id: 1000 + i, name: 'role', owner: i, area: 'role', stats: {}, tags: new Set(), data: { role: roles[i], alive: true }, damage: 0 });
    }
}
function alive(g, p) { return !!g.entities.get(1000 + p)?.data.alive; }
function role(g, p) { return String(g.entities.get(1000 + p)?.data.role ?? ''); }
function kill(g, p) { const e = g.entities.get(1000 + p); e.data.alive = false; }
function wolves(g) { return g.players.map((p) => p.id).filter((i) => alive(g, i) && role(g, i) === '狼人'); }
function villagers(g) { return g.players.map((p) => p.id).filter((i) => alive(g, i) && role(g, i) !== '狼人'); }
function checkWin(g) {
    const w = wolves(g).length, v = villagers(g).length;
    if (w === 0) {
        g.over = { winner: 'draw' };
        g.vars.winText = 1;
    }
    else if (w >= v) {
        g.over = { winner: wolves(g)[0] };
        g.vars.winText = 2;
    }
}
export const werewolf = {
    id: 'werewolf', title: '狼人杀', minSeats: 5, maxSeats: 5,
    create(seed, seats = 5) {
        const g = buildGame({ seed, seats, cards: {}, areas: [{ id: 'deck' }, { id: 'hand' }], heroStats: () => ({}) });
        assignRoles(g, seats);
        g.vars.phase = 0; // 0 night-wolves, 1 night-seer, 2 day-vote
        g.vars.nightKill = -1;
        g.vars.votes = 0;
        g.flow.actor = 0;
        return g;
    },
    view(g, viewer) {
        const seats = g.players.map((p) => ({
            seat: p.id, name: p.name, alive: alive(g, p.id),
            status: [alive(g, p.id) ? '' : '阵亡'].filter(Boolean),
            handCount: 0, hand: [],
        }));
        const phase = g.vars.phase ?? 0;
        const phaseName = phase === 0 ? '夜晚·狼人行动' : phase === 1 ? '夜晚·预言家查验' : '白天·投票';
        const myRole = viewer !== null ? role(g, viewer) : '';
        const canAct = viewer !== null && alive(g, viewer) && ((phase === 0 && myRole === '狼人') || (phase === 1 && myRole === '预言家') || phase === 2);
        return {
            game: 'werewolf', title: '狼人杀', you: viewer ?? -1, seats, table: [],
            chips: [phaseName, ...(viewer !== null ? [`你的身份 ${myRole}`] : [])],
            turn: { actor: null, step: phaseName, round: phase <= 1 ? 1 : 2 },
            prompt: canAct && viewer !== null ? { yours: true, text: phase === 2 ? '投出你要放逐的人' : '选择目标', actions: [] } : null,
            over: g.over ? { winner: g.over.winner, text: (g.vars.winText ?? 0) === 1 ? '村民阵营胜利' : (g.vars.winText === 2 ? '狼人阵营胜利' : '结束') } : null,
        };
    },
    intent(g, msg, seat) {
        if (g.over)
            return 'game over';
        if (!alive(g, seat))
            return 'you are dead';
        const phase = g.vars.phase ?? 0;
        if (msg.type === 'kill' && phase === 0 && role(g, seat) === '狼人') {
            const t = Number(msg.target);
            if (!alive(g, t) || role(g, t) === '狼人')
                return 'bad target';
            g.vars.nightKill = t;
            g.vars.phase = 1;
            return undefined;
        }
        if (msg.type === 'check' && phase === 1 && role(g, seat) === '预言家') {
            const t = Number(msg.target);
            g.vars.lastCheck = t;
            g.vars.lastCheckWolf = role(g, t) === '狼人' ? 1 : 0;
            g.vars.phase = 2;
            return undefined;
        }
        if (msg.type === 'vote' && phase === 2) {
            const t = Number(msg.target);
            if (!alive(g, t))
                return 'bad target';
            // collect one vote per alive player; when all have voted, tally plurality
            const votes = JSON.parse(String(g.entities.get(999)?.data.votes ?? '{}'));
            if (votes[String(seat)] !== undefined)
                return 'already voted';
            votes[String(seat)] = t;
            g.entities.set(999, { id: 999, name: 'votes', owner: 0, area: 'meta', stats: {}, tags: new Set(), data: { kind: 'meta', votes: JSON.stringify(votes) }, damage: 0 });
            const aliveCount = g.players.filter((p) => alive(g, p.id)).length;
            const castCount = Object.keys(votes).filter((k) => alive(g, Number(k))).length;
            if (castCount >= aliveCount) {
                // tally
                const tally = {};
                for (const [, tgt] of Object.entries(votes))
                    if (alive(g, tgt))
                        tally[String(tgt)] = (tally[String(tgt)] ?? 0) + 1;
                let best = 0, bestCount = 0, tie = false;
                for (const [k, c] of Object.entries(tally)) {
                    if (c > bestCount) {
                        best = Number(k);
                        bestCount = c;
                        tie = false;
                    }
                    else if (c === bestCount)
                        tie = true;
                }
                if (!tie && bestCount > 0)
                    kill(g, best); // plurality lynch; tie => no lynch
                checkWin(g);
                if (!g.over) {
                    const nk = g.vars.nightKill ?? -1;
                    if (nk >= 0)
                        kill(g, nk);
                    checkWin(g);
                    g.vars.nightKill = -1;
                    g.vars.phase = 0;
                    g.entities.delete(999);
                }
            }
            return undefined;
        }
        return 'unknown';
    },
};
registerGame(werewolf);
//# sourceMappingURL=werewolf.js.map