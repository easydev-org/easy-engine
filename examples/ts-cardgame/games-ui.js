// Generic multiplayer client for ALL games. One page: pick a game, join a room, play over WebSocket.
// Renders the generic GameView (seats/table/chips/prompt) — identical for every game module.
import { NetClient } from './net.js';
import { loadWasmGame } from './cardengine/games/host.js';
const $ = (id) => document.getElementById(id);
const board = $('board');
const hud = $('hud');
const logEl = $('log');
function log(m) { const d = document.createElement('div'); d.textContent = m; logEl.appendChild(d); while (logEl.childElementCount > 30)
    logEl.removeChild(logEl.firstChild); }
const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let view;
let net;
let spectating = false;
let gameId = 'blackjack';
let selected = new Set();
const tokenKey = () => `easy-engine:game-seat:${gameId}:${new URLSearchParams(location.search).get('room') || 'lobby'}`;
function render() {
    if (!view) {
        board.innerHTML = '<div class="waiting">连接中…</div>';
        return;
    }
    const v = view;
    hud.textContent = `${v.title} · 回合 ${v.turn.round} · ${v.turn.step}${v.spectator ? ' · 观战' : ''}`;
    board.innerHTML = '';
    for (const s of v.seats) {
        const el = document.createElement('div');
        el.className = 'seat' + (s.alive ? '' : ' dead') + (s.seat === v.you ? ' you' : '') + (v.turn.actor === s.seat ? ' active' : '');
        el.innerHTML = `<div class="r"><span class="nm">${escapeHtml(s.name)}</span><span class="st">${s.status.map(escapeHtml).join(' · ')}</span></div>
      <div class="hand">${s.hand.map((c) => `<button class="card ${selected.has(c.uid) ? 'sel' : ''}" data-uid="${c.uid}" title="${escapeHtml(c.suit || '')}">${escapeHtml(c.name)}${c.note ? `<b>${escapeHtml(c.note)}</b>` : ''}</button>`).join('')}</div>
      ${s.zones ? Object.entries(s.zones).map(([z, cards]) => `<div class="zone">${escapeHtml(z)}: ${cards.map((c) => escapeHtml(c.name)).join(' ')}</div>`).join('') : ''}
      ${s.handCount > s.hand.length ? `<div class="muted">手牌 ${s.handCount}</div>` : ''}`;
        board.appendChild(el);
    }
    if (v.table?.length) {
        const t = document.createElement('div');
        t.className = 'table';
        t.innerHTML = `<b>中央</b> ${v.table.map((c) => `<span class="tc">${escapeHtml(c.name)}${c.note ? `(${escapeHtml(c.note)})` : ''}</span>`).join(' ')}`;
        board.appendChild(t);
    }
    const chips = document.createElement('div');
    chips.className = 'chips';
    chips.textContent = (v.chips || []).join('  ·  ');
    board.appendChild(chips);
    if (v.prompt) {
        const p = document.createElement('div');
        p.className = 'prompt' + (v.prompt.yours ? ' yours' : '');
        p.innerHTML = `<span>${escapeHtml(v.prompt.text)}</span>`;
        if (v.prompt.yours) {
            for (const a of v.prompt.actions) {
                const b = document.createElement('button');
                b.textContent = a.label;
                b.onclick = () => act(a.type);
                p.appendChild(b);
            }
            // generic: a "出牌"/"play" button if hand cards are selectable
            if (v.seats[v.you]?.hand.length) {
                const b = document.createElement('button');
                b.textContent = '出选中牌';
                b.onclick = () => act('play');
                p.appendChild(b);
            }
        }
        board.appendChild(p);
    }
    if (v.over) {
        const o = document.createElement('div');
        o.className = 'over';
        o.textContent = v.over.text;
        board.appendChild(o);
    }
}
function act(type) {
    if (!net)
        return;
    const msg = { type };
    if (type === 'play')
        msg.uids = [...selected];
    if (type === 'ask') {
        msg.rank = document.getElementById('rank')?.value;
        msg.target = Number(document.getElementById('target')?.value);
    }
    if (type === 'kill' || type === 'check' || type === 'vote')
        msg.target = Number(document.getElementById('target')?.value ?? [...selected][0]);
    net.send({ type: 'intent', msg });
    selected.clear();
}
async function start() {
    const params = new URLSearchParams(location.search);
    // LOCAL WASM PACK: ?pack=<url-to-game.wasm>&seat=0&seats=2 runs the authority in-process.
    const packUrl = params.get('pack');
    if (packUrl) {
        const seat = Number(params.get('seat') || 0);
        const seats = Number(params.get('seats') || 2);
        const seed = Number(params.get('seed') || 1);
        const host = await loadWasmGame(packUrl, { seed, seats, seat }, {
            onView: (v) => { view = v; render(); },
            onError: (e) => log('错误: ' + e),
            onClose: () => log('关闭'),
        });
        window.__game = { get view() { return view; }, get local() { return true; }, send: (m) => host.send(m) };
        log('本地 wasm 包已加载: ' + packUrl);
        return;
    }
    const server = params.get('server') || `ws://${location.hostname}:8096/`;
    const room = params.get('room') || 'lobby';
    gameId = params.get('game') || 'blackjack';
    spectating = params.get('spectate') === '1';
    const saved = (() => { try {
        return localStorage.getItem(tokenKey()) || undefined;
    }
    catch {
        return undefined;
    } })();
    net = new NetClient(server, {
        onOpen: () => net.send(spectating ? { type: 'spectate', room } : { type: 'join', room, game: gameId, seats: Number(params.get('seats')) || undefined, ...(saved ? { token: saved } : {}) }),
        onState: (s) => {
            const st = s;
            if (st.type === 'joined') {
                if (st.token) {
                    try {
                        localStorage.setItem(tokenKey(), st.token);
                    }
                    catch { /* */ }
                }
                log(`座位 ${st.seat ?? '观战'} · ${st.game ?? ''}`);
                return;
            }
            if (st.type === 'error') {
                log('错误: ' + st.reason);
                return;
            }
            if (st.type === 'state' && st.seats) {
                view = st;
                render();
            }
        },
        onError: (e) => log('错误: ' + JSON.stringify(e)),
        onClose: () => log('断开'),
    }, undefined, { autoReconnect: true, jitter: 0.3 });
    net.connect();
    window.__game = { get view() { return view; }, get spectating() { return spectating; }, send: (m) => net.send(m) };
}
start();
//# sourceMappingURL=games-ui.js.map