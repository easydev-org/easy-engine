// P3 — THE APP SHELL. One entry point that ties together: the list of playable games (TS modules + .wasm
// packs), joining a server or running local-first, LAN hosting with a QR/IP fallback, a downloadable-pack
// loader, and swit-able THEME PACKS. Every game is played in the same generic games.html; the shell just
// decides WHICH authority (local .wasm pack / LAN host / official server) and WHICH theme.
import { BUILTIN_THEMES, applyTheme, parseTheme } from './theme.js';
import { joinQRSvg, guestPageUrl, parseManualEntry, lanAddresses } from './lan-discovery.js';
const $ = (id) => document.getElementById(id);
const listGames = async () => {
    // the built-in catalogue is static data mirrored from games/module.ts registration; packs append to it
    const res = await fetch('./games.json').catch(() => undefined);
    if (res && res.ok) {
        try {
            return await res.json();
        }
        catch { /* fall */ }
    }
    return BUILTIN_GAMES;
};
// Mirror of the registered games (kept in sync with src/cardengine/games/*.ts and wasm-packs/*.meta.json).
const BUILTIN_GAMES = [
    { id: 'blackjack', title: 'Blackjack', minSeats: 1, maxSeats: 4 },
    { id: 'uno', title: 'UNO', minSeats: 2, maxSeats: 6 },
    { id: 'gofish', title: 'Go Fish 钓鱼', minSeats: 2, maxSeats: 4 },
    { id: 'loveletter', title: 'Love Letter 情书', minSeats: 2, maxSeats: 2 },
    { id: 'doudizhu', title: '斗地主', minSeats: 3, maxSeats: 3 },
    { id: 'holdem', title: "Texas Hold'em 德州", minSeats: 2, maxSeats: 6 },
    { id: 'werewolf', title: '狼人杀', minSeats: 6, maxSeats: 6 },
    { id: 'autochess', title: '自走棋', minSeats: 2, maxSeats: 4 },
    { id: 'hearthstone', title: '炉石传说', minSeats: 2, maxSeats: 2 },
    { id: 'sanguosha', title: '三国杀', minSeats: 4, maxSeats: 4 },
];
const themes = [...BUILTIN_THEMES];
let theme = themes[0];
function initThemes() {
    const sel = $('theme');
    sel.innerHTML = '';
    for (const t of themes) {
        const o = document.createElement('option');
        o.value = t.id;
        o.textContent = t.title;
        sel.appendChild(o);
    }
    sel.onchange = () => { theme = themes.find((t) => t.id === sel.value) ?? themes[0]; applyTheme(theme); try {
        localStorage.setItem('easy-engine:theme', theme.id);
    }
    catch { /* */ } };
    try {
        const saved = localStorage.getItem('easy-engine:theme');
        if (saved) {
            const t = themes.find((x) => x.id === saved);
            if (t) {
                theme = t;
                sel.value = t.id;
            }
        }
    }
    catch { /* */ }
    applyTheme(theme);
}
async function initGames() {
    const games = await listGames();
    const wrap = $('games');
    wrap.innerHTML = '';
    for (const g of games) {
        const el = document.createElement('div');
        el.className = 'game';
        el.innerHTML = `<div class="t">${g.title}</div><div class="s">${g.minSeats}–${g.maxSeats} 人</div><span class="badge">${g.id}</span>`;
        el.onclick = () => playGame(g);
        wrap.appendChild(el);
    }
}
function params() { return new URLSearchParams(location.search); }
/** Navigate to the generic games page for a game, choosing the authority. */
function playGame(g) {
    const server = $('server').value.trim();
    const room = $('room').value || 'lobby';
    const seats = g.minSeats;
    const u = new URL('./games.html', location.href);
    u.searchParams.set('game', g.id);
    u.searchParams.set('room', room);
    u.searchParams.set('seats', String(seats));
    u.searchParams.set('theme', theme.id);
    if (server)
        u.searchParams.set('server', server);
    location.href = u.toString();
}
async function initJoinHost() {
    $('join').onclick = () => {
        const server = $('server').value.trim() || `ws://${location.hostname}:8096/`;
        const room = $('room').value || 'lobby';
        const u = new URL('./games.html', location.href);
        u.searchParams.set('server', server);
        u.searchParams.set('room', room);
        u.searchParams.set('theme', theme.id);
        location.href = u.toString();
    };
    $('host').onclick = async () => {
        // A real LAN host runs the Node server (src/server/lan-host.ts). In a pure static page we cannot open a
        // listening socket, so we surface the addresses + QR for the host the user started with `lan-host`, and
        // let guests join by IP (the mDNS fallback path).
        const addr = lanAddresses();
        const hostIp = addr[0] || location.hostname;
        const port = 8096;
        $('lanrow').classList.remove('hidden');
        $('lanaddr').textContent = `${hostIp}:${port}`;
        $('qr').innerHTML = joinQRSvg(hostIp, port, { room: $('room').value || 'lobby' });
        $('hostinfo').textContent = `本机地址 ${hostIp}:${port} · 用 lan-host 启动服务器后，其他设备扫码即可加入`;
        $('manualbtn').onclick = () => {
            try {
                const ws = parseManualEntry($('manual').value, port);
                $('server').value = ws;
                $('join').click();
            }
            catch (e) {
                $('hostinfo').textContent = '地址无效: ' + String(e);
            }
        };
    };
}
function initPackLoader() {
    const drop = $('drop');
    const file = $('file');
    const pick = () => file.click();
    drop.onclick = pick;
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer?.files?.[0]; if (f)
        loadPackFile(f); };
    file.onchange = () => { const f = file.files?.[0]; if (f)
        loadPackFile(f); };
}
/** Load a dropped .wasm pack locally: open the generic games page in local-first mode (?pack=<blobURL>). */
async function loadPackFile(f) {
    const buf = await f.arrayBuffer();
    const blob = new Blob([buf], { type: 'application/wasm' });
    const url = URL.createObjectURL(blob);
    const u = new URL('./games.html', location.href);
    u.searchParams.set('pack', url);
    u.searchParams.set('seat', '0');
    const seats = Number((prompt('几人游戏？(seats)', '2') || '2'));
    u.searchParams.set('seats', String(seats));
    u.searchParams.set('theme', theme.id);
    location.href = u.toString();
}
/** Optionally load a theme pack from a URL (?theme-pack=<url> → ./themes/<id>.theme.json). */
async function loadExternalTheme(url) {
    try {
        const res = await fetch(url);
        const t = parseTheme(await res.text());
        themes.push(t);
        initThemes();
        const sel = $('theme');
        sel.value = t.id;
        theme = t;
        applyTheme(t);
    }
    catch (e) {
        console.warn('theme pack load failed', e);
    }
}
function boot() {
    initThemes();
    initGames();
    initJoinHost();
    initPackLoader();
    const tp = params().get('theme-pack');
    if (tp)
        void loadExternalTheme(tp);
}
boot();
export { playGame, loadPackFile, guestPageUrl };
//# sourceMappingURL=app-shell.js.map