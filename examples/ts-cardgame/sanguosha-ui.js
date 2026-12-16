// 三国杀 — a DOM front-end over the generic cardengine's sanguosha ruleset.
//
// Two modes, same rendering:
//   - ONLINE (?server=ws://...): the server is authoritative; we send intents and render snapshots.
//   - LOCAL (default / no server): the ruleset runs in the page; we drive it directly so a demo works
//     with no backend (self-play / hotseat).
//
// The whole point: the SAME rules module drives both the browser and the server. This file is only UI.
import { NetClient } from './net.js';
import { perform, pass } from './cardengine/effects.js';
const $ = (id) => document.getElementById(id);
const root = $('board');
const hud = $('hud');
const logEl = $('log');
const IDENT_ZH = { lord: '主公', loyalist: '忠臣', rebel: '反贼' };
const SUIT = { spade: '♠', heart: '♥', club: '♣', diamond: '♦' };
// State our UI holds. In online mode `view` comes from the server; in local mode we derive it.
let view;
let online = false;
let spectating = false;
let net;
let clientReqSeq = 0;
let lastClientReq = '';
/** stamp outgoing actions with a client reqId (end-to-end trace: echoed back in the ack) */
function clientReqId() { clientReqSeq++; lastClientReq = 'c' + clientReqSeq.toString(36) + '-' + Date.now().toString(36); return lastClientReq; }
// ---------- rendering ----------
function render() {
    if (!view) {
        root.innerHTML = '<div class="waiting">连接中…</div>';
        return;
    }
    const v = view;
    hud.textContent = `${v.spectator ? '👁 观战 · ' : ''}回合 ${v.turn.number} · 阶段 ${v.turn.phase} · 轮到 ${v.players[v.turn.active]?.name ?? '?'}`;
    root.innerHTML = '';
    // the table: one card per player
    for (const p of v.players) {
        const card = document.createElement('div');
        card.className = 'seat' + (p.alive ? '' : ' dead') + (p.seat === v.turn.active ? ' active' : '') + (p.seat === v.seat ? ' you' : '');
        card.dataset.seat = String(p.seat);
        card.innerHTML = `
      <div class="row"><span class="name">${escapeHtml(p.name)}</span>
        <span class="ident ${p.identity}">${p.isLord ? '👑' : ''}${IDENT_ZH[p.identity] ?? p.identity}</span></div>
      <div class="row hp">${'❤'.repeat(p.hp)}${'·'.repeat(Math.max(0, p.maxHp - p.hp))} <span class="num">${p.hp}/${p.maxHp}</span></div>
      <div class="equip">${p.equip.map((e) => `<span class="eq" title="${e.slot}">${escapeHtml(e.name)}</span>`).join('') || '<span class="muted">无装备</span>'}</div>
      <div class="handcount">手牌 ${p.handCount}</div>`;
        root.appendChild(card);
    }
    // your hand
    const me = v.spectator ? undefined : v.players[v.seat];
    const handWrap = document.createElement('div');
    handWrap.className = 'hand';
    if (v.spectator) {
        handWrap.innerHTML = '<span class="muted">观战中 —— 手牌对观众隐藏</span>';
    }
    else if (me && me.hand.length) {
        for (const c of me.hand) {
            const el = document.createElement('button');
            el.className = 'card ' + c.kind;
            el.dataset.uid = String(c.uid);
            el.innerHTML = `<span class="cn">${escapeHtml(c.name)}</span><span class="cb">${SUIT[c.suit] ?? ''}${c.rank || ''}</span>`;
            el.onclick = () => playCard(c);
            handWrap.appendChild(el);
        }
    }
    else {
        handWrap.innerHTML = '<span class="muted">（无手牌）</span>';
    }
    root.appendChild(handWrap);
    // prompt controls (a response window is open) — spectators never act
    if (v.prompt && !v.spectator) {
        const pr = document.createElement('div');
        pr.className = 'prompt' + (v.prompt.yours ? ' yours' : '');
        pr.textContent = v.prompt.yours ? `请你响应：${v.prompt.reason}` : `等待 ${v.players[v.prompt.player]?.name ?? ''} 响应…`;
        if (v.prompt.yours) {
            const passBtn = document.createElement('button');
            passBtn.textContent = '放弃';
            passBtn.onclick = () => act({ type: 'pass' });
            pr.appendChild(passBtn);
        }
        root.appendChild(pr);
    }
    // end turn
    if (!v.over && !v.prompt && !v.spectator && v.turn.active === v.seat) {
        const end = document.createElement('button');
        end.className = 'endturn';
        end.textContent = '结束回合';
        end.onclick = () => act({ type: 'end' });
        root.appendChild(end);
    }
    // game over
    if (v.over) {
        const over = document.createElement('div');
        over.className = 'over';
        over.textContent = v.over.winner === 'draw' ? '平局' : `胜者：${v.players[v.over.winner]?.name ?? ''}`;
        root.appendChild(over);
    }
}
const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function log(msg) {
    const line = document.createElement('div');
    line.textContent = msg;
    logEl.appendChild(line);
    while (logEl.childElementCount > 40)
        logEl.removeChild(logEl.firstChild);
}
// ---------- actions ----------
// Behaviours that need a target open a tiny target picker (click an opponent seat).
const TARGETED = new Set(['sg:sha', 'sg:duel']);
function playCard(c) {
    const type = behaviourFor(c.kind);
    if (!type) {
        log(`「${c.name}」现在不能出`);
        return;
    }
    if (TARGETED.has(type)) {
        chooseTarget((targetSeat) => act({ type: 'act', action: { type, actor: c.uid, target: { kind: 'player', id: targetSeat } } }));
    }
    else {
        act({ type: 'act', action: { type, actor: c.uid } });
    }
}
function behaviourFor(kind) {
    switch (kind) {
        case 'sha': return 'sg:sha';
        case 'shan': return 'sg:shan';
        case 'tao': return 'sg:tao';
        case 'equip': return 'sg:equip';
        case 'trick': return 'sg:duel';
        default: return undefined;
    }
}
// asking the UI to pick a target: highlight other seats, resolve on click
function chooseTarget(cb) {
    log('选择目标…');
    for (const el of root.querySelectorAll('.seat')) {
        const seat = Number(el.dataset.seat);
        if (!view || seat === view.seat)
            continue;
        el.classList.add('targetable');
        el.onclick = () => { clearTargets(); cb(seat); };
    }
}
function clearTargets() {
    for (const el of root.querySelectorAll('.seat')) {
        el.classList.remove('targetable');
        el.onclick = null;
    }
    render();
}
// ---------- transport: online vs local ----------
function act(msg) {
    if (online) {
        net?.send({ ...msg, reqId: clientReqId() });
        return;
    }
    localAct(msg);
}
// LOCAL mode: import the ruleset lazily and drive it in-page. Kept separate so the online path is pure.
let localAct = () => { };
async function main() {
    const params = new URLSearchParams(location.search);
    const serverUrl = params.get('server');
    if (params.get('spectate') === '1') {
        if (!serverUrl) {
            root.innerHTML = '<div class="waiting">观战需要 ?server=ws://…</div>';
            return;
        }
        online = true;
        spectating = true;
        startOnline(serverUrl, params.get('room') || 'sg');
    }
    else if (serverUrl) {
        online = true;
        startOnline(serverUrl, params.get('room') || 'sg');
    }
    else {
        await startLocal();
    }
    render();
}
function startOnline(url, room) {
    let mySeat = 0;
    // reconnect token persisted per (room) so a reload/reconnect reclaims the same seat (players only).
    const tokenKey = `easy-engine:sg-seat:${room}`;
    const savedToken = (() => { try {
        return localStorage.getItem(tokenKey) || undefined;
    }
    catch {
        return undefined;
    } })();
    // DELTA mode (?delta=1): keep a local engine, rebuild it from the server's replay log on connect,
    // then apply delta frames incrementally instead of receiving full snapshots each step.
    const useDelta = new URLSearchParams(location.search).get('delta') === '1';
    let local;
    let localSeq = -1;
    let syncing = false; // debounce: only one outstanding sync request at a time
    let sgmod;
    const onLog = async (frame) => {
        try {
            sgmod = sgmod ?? await import('./cardengine/sanguosha.js');
            const f = frame;
            const since = f.since ?? 0;
            const tail = f.actions ?? [];
            if (since > 0 && local) {
                for (const { seat, action } of tail)
                    sgmod.applyReplayAction(local, seat, action);
            }
            else {
                local = sgmod.playReplay(frame);
            }
            if (typeof f.seq === 'number')
                localSeq = f.seq;
            else
                localSeq += tail.length;
            if (local) {
                view = sgmod.viewOf(local, spectating ? null : mySeat);
                render();
            }
            if (useDelta)
                net.send({ type: 'ack', seq: localSeq, reqId: lastClientReq });
        }
        catch (e) {
            log('重建失败：' + String(e));
            console.error('onLog', e);
        }
    };
    net = new NetClient(url, {
        onOpen: () => {
            log(spectating ? '已连接 · 观战' : '已连接服务器');
            if (spectating) {
                net.send({ type: 'spectate', room });
                return;
            }
            net.send({ type: 'join', room, ...(savedToken ? { token: savedToken } : {}) });
        },
        onState: (s) => {
            const st = s;
            if (st.type === 'joined') {
                const j = s;
                if (typeof j.seat === 'number')
                    mySeat = j.seat;
                if (j.token) {
                    try {
                        localStorage.setItem(tokenKey, j.token);
                    }
                    catch { /* ignore */ }
                }
                // delta mode: pull the authoritative replay log and rebuild locally
                if (useDelta) {
                    syncing = true;
                    net.send({ type: 'sync', since: Math.max(0, localSeq) });
                }
                return;
            }
            if (st.type === 'log') {
                syncing = false;
                log('同步中…');
                void onLog(s);
                return;
            }
            if (st.type === 'delta') {
                if (!useDelta || !local || !sgmod)
                    return; // snapshot mode ignores deltas
                const d = s;
                if (d.seq !== undefined && localSeq >= 0) {
                    if (d.seq <= localSeq)
                        return; // already applied (out of order / replay)
                    if (d.seq !== localSeq + 1) {
                        if (!syncing) {
                            syncing = true;
                            net.send({ type: 'sync', since: Math.max(0, localSeq) });
                        }
                        return;
                    } // gap -> incremental resync
                }
                sgmod.applyReplayAction(local, d.seat, d.action);
                if (d.seq !== undefined) {
                    localSeq = d.seq;
                    net.send({ type: 'ack', seq: localSeq, reqId: lastClientReq });
                }
                view = sgmod.viewOf(local, spectating ? null : mySeat);
                render();
                return;
            }
            // full snapshot frame
            if (st.type === 'state' && st.turn) {
                if (typeof s.seat === 'number')
                    mySeat = s.seat;
                if (useDelta) {
                    // A snapshot in delta mode is only an authoritative CHECKPOINT. Render from the local engine
                    // (deltas keep it current); only resync from the log if the checkpoint is genuinely ahead.
                    const sseq = s.seq ?? -1;
                    if (!local || !sgmod) {
                        if (!syncing) {
                            syncing = true;
                            net.send({ type: 'sync', since: 0 });
                        }
                        return;
                    }
                    if (sseq > localSeq + 1) {
                        if (!syncing) {
                            syncing = true;
                            net.send({ type: 'sync', since: Math.max(0, localSeq) });
                        }
                        return;
                    } // missed 2+ -> incremental resync
                    view = sgmod.viewOf(local, spectating ? null : mySeat);
                    render();
                    return;
                }
                view = s;
                render();
            }
        },
        onError: (e) => { const er = e; log('错误：' + String(er?.reason ?? e) + (er?.reqId ? ` [${er.reqId}]` : '')); },
        onClose: () => log('连接断开（自动重连中…）'),
    }, undefined, { autoReconnect: true, jitter: 0.3, stallTimeoutMs: 45000 });
    window.__sg = {
        get seat() { return mySeat; },
        get view() { return view; },
        get spectating() { return spectating; },
        get delta() { return useDelta; },
        get localSeq() { return localSeq; },
        send: (m) => net?.send(m),
        get online() { return true; },
    };
    net.connect();
}
// Local (no server): run the ruleset in-page. Exposes a debug hook for e2e.
async function startLocal() {
    const sg = await import('./cardengine/sanguosha.js');
    const { newGameView, applyIntent, promptOf } = makeLocalDriver(sg);
    let g = sg.createSanguosha({ seed: 12345 });
    const seat = 0;
    const refresh = () => { view = newGameView(g, seat); render(); };
    localAct = (msg) => {
        const err = applyIntent(g, msg, seat);
        if (err)
            log('无效：' + err);
        refresh();
    };
    // auto-advance AI seats so a single human can play a 4-player table
    const pump = () => { g = aiStepAll(g, sg, seat); refresh(); };
    pump();
    window.__sg = {
        get seat() { return seat; },
        get view() { return view; },
        get state() { return g; },
        get online() { return false; },
        send: (m) => { localAct(m); pump(); },
        // e2e: play a specific hand card (by kind) at a target seat, then let AI reply
        playKind: (kind, targetSeat) => {
            const me = g.players[seat];
            const card = (me.areas.hand?.items ?? []).map((id) => g.entities.get(id)).find((c) => c.data.kind === kind);
            if (!card)
                return false;
            const type = { sha: 'sg:sha', shan: 'sg:shan', tao: 'sg:tao', equip: 'sg:equip', trick: 'sg:duel' }[kind];
            const t = targetSeat !== undefined ? { kind: 'player', id: targetSeat } : undefined;
            const err = applyIntent(g, { type: 'act', action: { type, actor: card.id, ...(t ? { target: t } : {}) } }, seat);
            if (err)
                return false;
            pump();
            return true;
        },
        endTurn: () => { localAct({ type: 'end' }); pump(); },
        refresh,
    };
    refresh();
}
// ---- local driver helpers (view + intent + AI), shared shape with the server ----
function makeLocalDriver(sg) {
    return {
        newGameView(g, seat) {
            const players = g.players.map((p) => {
                const h = g.entities.get(p.hero);
                const hand = (p.areas.hand?.items ?? []).map((id) => g.entities.get(id));
                return {
                    seat: p.id, name: h.name, identity: String(h.data.identity ?? ''),
                    hp: Math.max(0, (h.stats.maxHp ?? 4) - (h.damage ?? 0)), maxHp: h.stats.maxHp ?? 4,
                    alive: h.area === 'hero', isLord: h.data.identity === 'lord',
                    equip: (p.areas.equip?.items ?? []).map((id) => { const e = g.entities.get(id); return { uid: e.id, name: e.name, slot: String(e.data.slot ?? '') }; }),
                    handCount: hand.length,
                    hand: p.id === seat ? hand.map((c) => ({ uid: c.id, name: c.name, kind: String(c.data.kind ?? ''), suit: String(c.data.suit ?? ''), rank: Number(c.data.rank ?? 0) })) : [],
                };
            });
            return {
                turn: { active: g.turn.active, number: g.turn.number, phase: g.turn.phase }, seat, players,
                over: g.over ?? null,
                prompt: g.prompt ? { yours: g.prompt.player === seat, player: g.prompt.player, reason: g.prompt.reason, allow: g.prompt.allow ?? null, onPassCount: g.prompt.onPass ? g.prompt.onPass.length : 0 } : null,
                dying: g.dying ? { entity: g.dying.entity, seat: g.entities.get(g.dying.entity)?.owner ?? -1 } : null,
                deckCount: g.players[seat]?.areas.deck?.items.length ?? 0,
            };
        },
        applyIntent(g, msg, seat) {
            if (g.over)
                return '游戏结束';
            if (msg.type === 'pass') {
                if (!g.prompt)
                    return '无窗口';
                return pass(g, g.prompt.player).ok ? undefined : '无法放弃';
            }
            if (msg.type === 'end') {
                if (g.turn.active !== seat)
                    return '不是你的回合';
                sg.sgEndTurn(g);
                return undefined;
            }
            const a = msg.action;
            const ent = g.entities.get(a.actor);
            if (!ent)
                return '无此牌';
            const res = perform(g, { type: a.type, actor: a.actor, player: ent.owner, ...(a.target ? { target: a.target } : {}) });
            return res.ok ? undefined : res.reason;
        },
        promptOf(g) { return g.prompt; },
    };
}
// A tiny AI: for each non-human seat whose turn it is (or who must respond), take legal simple actions.
function aiStepAll(g, sg, humanSeat) {
    for (let guard = 0; guard < 40; guard++) {
        if (g.over)
            break;
        // a prompt for a non-human seat: try to satisfy it (rescue with 桃 / dodge with 闪 / duel with 杀), else pass
        if (g.prompt && g.prompt.player !== humanSeat) {
            const who = g.prompt.player;
            const hand = (g.players[who]?.areas.hand?.items ?? []).map((id) => g.entities.get(id)) ?? [];
            const want = hand.find((c) => ['shan', 'tao', 'sha'].includes(String(c.data.kind)));
            let done = false;
            if (want) {
                const type = want.data.kind === 'shan' ? 'sg:shan' : want.data.kind === 'tao' ? 'sg:tao' : 'sg:duelSha';
                const r = perform(g, { type, actor: want.id, player: who });
                done = r.ok;
            }
            if (!done)
                pass(g, who);
            continue;
        }
        const active = g.turn.active;
        if (active === humanSeat)
            break;
        // AI turn: play 桃 if wounded, equip, then 杀 an adjacent enemy, then end
        const me = g.players[active];
        const hero = g.entities.get(me.hero);
        const wounded = (hero.stats.maxHp ?? 4) - (hero.damage ?? 0) < (hero.stats.maxHp ?? 4);
        const hand = me.areas.hand?.items.map((id) => g.entities.get(id)) ?? [];
        const kindOf = (c) => String(c.data.kind);
        let acted = false;
        if (wounded) {
            const tao = hand.find((c) => kindOf(c) === 'tao');
            if (tao && perform(g, { type: 'sg:tao', actor: tao.id, player: active }).ok) {
                acted = true;
                continue;
            }
        }
        const eq = hand.find((c) => kindOf(c) === 'equip');
        if (eq && perform(g, { type: 'sg:equip', actor: eq.id, player: active }).ok) {
            acted = true;
            continue;
        }
        const sha = hand.find((c) => kindOf(c) === 'sha');
        if (sha) {
            const target = nearestEnemy(g, sg, active);
            if (target !== undefined && perform(g, { type: 'sg:sha', actor: sha.id, player: active, target: { kind: 'entity', id: g.players[target].hero } }).ok) {
                acted = true;
                continue;
            }
        }
        sg.sgEndTurn(g);
    }
    return g;
}
function nearestEnemy(g, sg, p) {
    for (let d = 1; d < g.players.length; d++) {
        const a = (p + d) % g.players.length, b = (p - d + g.players.length) % g.players.length;
        for (const cand of [a, b]) {
            const pl = g.players[cand];
            if (!pl)
                continue;
            const h = g.entities.get(pl.hero);
            if (h.area === 'hero' && sg.inRange(g, p, cand))
                return cand;
        }
    }
    return undefined;
}
main().catch((err) => { console.error(err); document.body.innerHTML = `<pre style="color:#f66;padding:16px">${err}</pre>`; });
//# sourceMappingURL=sanguosha-ui.js.map