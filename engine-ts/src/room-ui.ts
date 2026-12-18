// ROOM PAGE — a standalone room screen for online rooms, matchmaking queue, and local rooms.
//
//   room.html?game=<id>&room=<code>&seats=<n>&server=<ws>          join an existing room (create on first join)
//   room.html?game=<id>&seats=<n>&server=<ws>&create=1             create a room and wait for players
//   room.html?game=<id>&seats=<n>&server=<ws>&match=1              matchmaking queue: waits until enough
//                                                                  players are queued, then enters the matched room
//   room.html?game=<id>&seats=<n>&mode=local                        local room: add local identities to seats
//
// The room screen shows the game, the room code, all seats (joined / empty), and the invite link/QR.
// The game only starts when ALL seats are taken ("必须满人才能进游戏"): the 开始游戏 button is enabled
// only when full, and online clients are moved into the game automatically when the table fills up.
// A matched queue creates the room on the SERVER (seats reserved with tokens) only once enough players
// are waiting; each player then stores its token and goes straight to the room/game.
import { NetClient } from './net.js';
import { activeSession, getToken, setToken, loadSessions, createSession, selectSession, renameSession } from './session.js';
import { metaFor, iconSvg } from './game-meta.js';
import { initPWA } from './pwa.js';
import { joinQRSvg } from './lan-discovery.js';

const $ = (id: string) => document.getElementById(id)!;
const params = new URLSearchParams(location.search);
const gameId = params.get('game') || 'blackjack';
const seats = Math.max(1, Number(params.get('seats') || 2));
const server = params.get('server') || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/`;
const mode = params.get('match') === '1' ? 'match' : params.get('mode') === 'local' ? 'local' : 'online';
let room = params.get('room') || '';
const create = params.get('create') === '1';
const meta = metaFor(gameId);

const details = $('details'), statusEl = $('status'), seatsEl = $('seats'), actionsEl = $('actions'), codeEl = $('code'), inviteEl = $('invite'), qrEl = $('qr') as HTMLElement | null;
let net: NetClient | undefined;
let localState: { seats: number; joined: (string | null)[]; activeSeat: number } | undefined;
let started = false;
let navigating = false;
let members: { seat: number; name: string; online: boolean; joined: boolean }[] = [];

function setChrome(): void {
  const icon = $('gameIcon'); if (icon) icon.innerHTML = iconSvg(meta.icon);
  const title = $('gameTitle'); if (title) title.textContent = meta.title;
  document.body.style.setProperty('--game', meta.color);
  document.body.style.setProperty('--game-soft', meta.soft);
  const roomKey = 'easy-engine:room:' + (room || 'new');
  document.title = meta.title + ' · 房间';
  void roomKey;
}

function serverHttp(): string { return server.replace(/^ws(s?):\/\//i, 'http$1://').replace(/\/?$/, '/'); }

function inviteUrl(): string {
  const u = new URL('./room.html', location.href);
  u.searchParams.set('game', gameId); u.searchParams.set('seats', String(seats)); u.searchParams.set('room', room);
  if (params.get('server')) u.searchParams.set('server', params.get('server')!);
  return u.toString();
}

function renderSeats(): void {
  if (!localState && !members.length) { seatsEl.innerHTML = ''; return; }
  const list = localState ? localState.joined.map((n, i) => ({ seat: i, name: n ?? `P${i + 1}`, joined: n !== null, online: false })) : members;
  seatsEl.innerHTML = '';
  for (const m of list) {
    const el = document.createElement('div');
    el.className = 'seat-chip' + (m.joined ? ' joined' : ' empty');
    el.innerHTML = `<span class="n">${m.seat + 1}</span><span class="nm">${m.joined ? escapeHtml(m.name) : '空位'}</span>${m.joined && !localState ? `<span class="dot ${m.online ? 'on' : 'off'}"></span>` : ''}`;
    seatsEl.appendChild(el);
  }
  const joined = list.filter((m) => m.joined).length;
  statusEl.textContent = joined >= seats ? '人齐了，可以开始！' : `等待玩家加入… ${joined}/${seats}`;
  actionsEl.innerHTML = '';
  const startBtn = document.createElement('button');
  startBtn.className = 'btn btn--primary btn--lg'; startBtn.id = 'startBtn';
  startBtn.textContent = joined >= seats ? '开始游戏' : `还差 ${seats - joined} 人`;
  startBtn.disabled = joined < seats || started;
  startBtn.onclick = () => goGame();
  actionsEl.appendChild(startBtn);
  if (joined >= seats && !started && !navigating && mode !== 'local') { navigating = true; setTimeout(() => goGame(), 900); }
}

function escapeHtml(s: string): string { return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!)); }

function goGame(): void {
  if (started) return;
  started = true; navigating = true;
  const ses = activeSession();
  const u = new URL('./games.html', location.href);
  if (localState) {
    // persist the local room (joined seats) so the game page resumes it
    try { localStorage.setItem('easy-engine:localroom:' + room, JSON.stringify(localState)); } catch { /* */ }
    u.searchParams.set('pack', `./packs/${gameId}.wasm`);
    u.searchParams.set('seat', '0'); u.searchParams.set('seats', String(seats));
    u.searchParams.set('localroom', '1'); u.searchParams.set('room', room);
    if (params.get('theme')) u.searchParams.set('theme', params.get('theme')!);
    u.searchParams.set('session', ses.id);
  } else {
    u.searchParams.set('server', server); u.searchParams.set('room', room); u.searchParams.set('game', gameId);
    u.searchParams.set('seats', String(seats)); u.searchParams.set('session', ses.id);
  }
  location.href = u.toString();
}

// ------------------------------------------------------------------ LOCAL ROOM
function initLocal(): void {
  const saved = (() => { try { return JSON.parse(localStorage.getItem('easy-engine:localroom:' + room) || 'null'); } catch { return null; } })();
  localState = saved && Array.isArray(saved.joined) && saved.joined.length === seats ? saved : { seats, joined: new Array(seats).fill(null), activeSeat: 0 };
  const ses = activeSession();
  if (!localState!.joined.some((n) => n === ses.name)) {
    const first = localState!.joined.findIndex((n) => n === null);
    if (first >= 0) localState!.joined[first] = ses.name;
  }
  renderSeats();
  seatsEl.querySelectorAll<HTMLElement>('.seat-chip.empty').forEach((el) => {
    el.classList.add('clickable');
    el.onclick = () => {
      const idx = Array.from(seatsEl.children).indexOf(el);
      const st = loadSessions();
      const name = (prompt(`加入座位 ${idx + 1} 的玩家名字`, `玩家${st.list.length + 1}`) || '').trim();
      if (!name) return;
      createSession(name, false);
      localState!.joined[idx] = name;
      renderSeats();
      bindLocalSeats();
    };
  });
}
function bindLocalSeats(): void {
  seatsEl.querySelectorAll<HTMLElement>('.seat-chip.empty').forEach((el) => {
    el.classList.add('clickable');
    el.onclick = () => {
      const idx = Array.from(seatsEl.children).indexOf(el);
      const st = loadSessions();
      const name = (prompt(`加入座位 ${idx + 1} 的玩家名字`, `玩家${st.list.length + 1}`) || '').trim();
      if (!name) return;
      createSession(name, false);
      localState!.joined[idx] = name;
      renderSeats(); bindLocalSeats();
    };
  });
}

// ------------------------------------------------------------------ ONLINE ROOM
function initOnline(): void {
  const ses = activeSession();
  const saved = room ? getToken(ses.id, server, room) : undefined;
  net = new NetClient(server, {
    onOpen: () => {
      net!.send({ type: 'join', room: room || ('room-' + Math.random().toString(36).slice(2, 6)), game: gameId, name: ses.name, seats, ...(saved ? { token: saved } : {}) });
    },
    onState: (st: any) => {
      if (st.type === 'joined') {
        room = st.room || room;
        if (st.token) setToken(ses.id, server, room, st.token);
        codeEl.textContent = room;
        const inv = inviteUrl();
        inviteEl.innerHTML = `<input class="inp" readonly value="${escapeHtml(inv)}"/><button class="btn btn--sm" id="copyInvite">复制</button>`;
        ($('copyInvite') as HTMLButtonElement).onclick = async () => { try { await navigator.clipboard.writeText(inv); ($('copyInvite') as HTMLElement).textContent = '已复制'; } catch { /* */ } };
        if (qrEl) void joinQRSvg(location.hostname, Number(location.port) || (location.protocol === 'https:' ? 443 : 80), {}).catch(() => {}).then(() => { /* qr optional */ });
        statusEl.textContent = '已加入房间，等待玩家…';
        return;
      }
      if (st.type === 'room') {
        members = st.members || [];
        if (st.seats) (window as any).__roomSeats = st.seats;
        renderSeats();
        return;
      }
      if (st.type === 'error') { statusEl.textContent = '错误: ' + st.reason; }
    },
    onError: (e) => { statusEl.textContent = '连接失败: ' + String(e); },
    onClose: () => { if (!started) statusEl.textContent = '连接已断开'; },
  }, undefined, { autoReconnect: true, jitter: 0.3 });
  net.connect();
}

// ------------------------------------------------------------------ MATCH QUEUE
function initMatch(): void {
  const ses = activeSession();
  statusEl.textContent = `正在匹配 ${meta.title}（${seats} 人）…`;
  let matched = false;
  net = new NetClient(server, {
    onOpen: () => net!.send({ type: 'queue', game: gameId, name: ses.name, seats }),
    onState: (st: any) => {
      if (st.type === 'queue') {
        if (st.cancelled) return;
        const w = Number(st.waiting || 0), n = Number(st.need || seats);
        statusEl.textContent = `匹配中… 已就位 ${w}/${n}`;
        const bar = $('queueBar'); if (bar) bar.style.width = `${Math.min(100, Math.round((w / Math.max(1, n)) * 100))}%`;
      }
      if (st.type === 'matched') {
        matched = true;
        room = st.room;
        setToken(ses.id, server, room, st.token);
        statusEl.textContent = '匹配成功！进入房间…';
        const btn = $('cancelQueue') as HTMLButtonElement | null; if (btn) btn.disabled = true;
        setTimeout(() => {
          const u = new URL('./games.html', location.href);
          u.searchParams.set('server', server); u.searchParams.set('room', room); u.searchParams.set('game', gameId);
          u.searchParams.set('seats', String(st.seats || seats)); u.searchParams.set('session', ses.id);
          location.href = u.toString();
        }, 600);
      }
      if (st.type === 'error') statusEl.textContent = '匹配失败: ' + st.reason;
    },
    onError: (e) => { statusEl.textContent = '连接失败: ' + String(e); },
    onClose: () => { if (!matched) statusEl.textContent = '连接已断开'; },
  }, undefined, { autoReconnect: true, jitter: 0.3 });
  net.connect();
  const cancel = $('cancelQueue') as HTMLButtonElement | null;
  if (cancel) cancel.onclick = () => { if (net) { net.send({ type: 'unqueue', game: gameId }); } location.href = './shell.html'; };
}

function init(): void {
  initPWA();
  setChrome();
  const titleEl = document.getElementById('title'); if (titleEl) titleEl.textContent = meta.title;
  const subEl = document.getElementById('subtitle'); if (subEl) subEl.textContent = mode === 'match' ? '匹配队列' : mode === 'local' ? '本地房间（同机多人）' : '等待玩家加入';
  const big = document.getElementById('bigIcon'); if (big) big.innerHTML = iconSvg(meta.icon);
  const who = document.getElementById('who'); if (who) who.textContent = '角色：' + activeSession().name;
  if (mode === 'local') {
    (document.getElementById('queueBox') as HTMLElement).classList.add('hidden');
    ($('inviteRow') as HTMLElement).classList.add('hidden');
    codeEl.textContent = room || (room = 'local-' + Math.random().toString(36).slice(2, 6));
    initLocal();
  } else if (mode === 'match') {
    ($('inviteRow') as HTMLElement).classList.add('hidden');
    codeEl.textContent = '匹配中';
    seatsEl.innerHTML = '';
    (actionsEl as HTMLElement).innerHTML = '';
    (document.getElementById('queueBox') as HTMLElement).classList.remove('hidden');
    initMatch();
  } else {
    (document.getElementById('queueBox') as HTMLElement).classList.add('hidden');
    if (create || !room) room = room || 'room-' + Math.random().toString(36).slice(2, 6);
    codeEl.textContent = room;
    // placeholder table until the server sends the room roster (works even if the server is unreachable)
    members = Array.from({ length: seats }, (_, i) => ({ seat: i, name: `P${i + 1}`, online: false, joined: false }));
    renderSeats();
    initOnline();
  }
}
init();
