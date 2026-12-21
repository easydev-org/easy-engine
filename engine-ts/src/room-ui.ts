// ROOM PAGE — a standalone room screen for online rooms, matchmaking queue, single-player vs AI, and local rooms.
//
//   room.html?game=<id>&room=<code>&seats=<n>&server=<ws>          join an existing room (create on first join)
//   room.html?game=<id>&seats=<n>&server=<ws>&create=1             create a room (host) and wait for players
//   room.html?game=<id>&seats=<n>&server=<ws>&match=1              matchmaking queue: waits until enough
//                                                                  players are queued, then enters the matched room
//   room.html?game=<id>&seats=<n>&mode=ai                           single-player vs AI (other seats = heuristic AI)
//   room.html?game=<id>&seats=<n>&mode=local                        local room: add local identities to seats
//
// Online room screen: shows the game, room code, a SEAT LAYOUT (joined / empty / AI), and the invite
// link/QR to copy and send to friends. The room HOST (the first human to join) can add an AI to an empty
// seat (or remove one). The game only starts when ALL seats are taken ("必须满人才能进游戏"): the 开始游戏
// button is enabled only when full, and online clients are moved into the game automatically when the
// table fills up. A matched queue creates the room on the SERVER (seats reserved with tokens) only once
// enough players are waiting; each player then stores its token and goes straight to the room/game.
import { NetClient } from './net.js';
import { activeSession, getToken, setToken, loadSessions, createSession, selectSession, renameSession } from './session.js';
import { metaFor, iconSvg } from './game-meta.js';
import { initPWA } from './pwa.js';

const $ = (id: string) => document.getElementById(id)!;
const params = new URLSearchParams(location.search);
const gameId = params.get('game') || 'blackjack';
const seats = Math.max(1, Number(params.get('seats') || 2));
const server = params.get('server') || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/`;
const mode = params.get('match') === '1' ? 'match' : params.get('mode') === 'ai' ? 'ai' : params.get('mode') === 'local' ? 'local' : 'online';
let room = params.get('room') || '';
const create = params.get('create') === '1';
const meta = metaFor(gameId);

const statusEl = $('status'), seatsEl = $('seats'), actionsEl = $('actions'), codeEl = $('code'), inviteEl = $('invite'), qrEl = $('qr') as HTMLElement | null;
let net: NetClient | undefined;
let localState: { seats: number; joined: (string | null)[]; activeSeat: number; bots?: (string | null)[] } | undefined;
let started = false;
let navigating = false;
let members: { seat: number; name: string; online: boolean; joined: boolean; bot?: string | null; host?: boolean }[] = [];
let mySeat = -1;
let isHost = create || mode === 'ai' || mode === 'local';
let fullTimer: number | undefined;

const AI_NAME = 'AI·启发式';

function setChrome(): void {
  const icon = $('gameIcon'); if (icon) icon.innerHTML = iconSvg(meta.icon);
  const title = $('gameTitle'); if (title) title.textContent = meta.title;
  document.body.style.setProperty('--game', meta.color);
  document.body.style.setProperty('--game-soft', meta.soft);
  document.title = meta.title + ' · 房间';
}

function serverHttp(): string { return server.replace(/^ws(s?):\/\//i, 'http$1://').replace(/\/?$/, '/'); }

function inviteUrl(): string {
  const u = new URL('./room.html', location.href);
  u.searchParams.set('game', gameId); u.searchParams.set('seats', String(seats)); u.searchParams.set('room', room);
  if (params.get('server')) u.searchParams.set('server', params.get('server')!);
  return u.toString();
}

function escapeHtml(s: string): string { return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!)); }

function goGame(): void {
  if (started) return;
  started = true; navigating = true;
  const ses = activeSession();
  const u = new URL('./games.html', location.href);
  if (localState) {
    // persist the local room (joined seats + AI seats) so the game page resumes it
    try { localStorage.setItem('easy-engine:localroom:' + room, JSON.stringify(localState)); } catch { /* */ }
    u.searchParams.set('pack', `./packs/${gameId}.wasm`);
    u.searchParams.set('seat', '0'); u.searchParams.set('seats', String(seats));
    u.searchParams.set('localroom', '1'); u.searchParams.set('room', room);
    if (mode === 'ai') u.searchParams.set('ai', '1');
    if (params.get('theme')) u.searchParams.set('theme', params.get('theme')!);
    u.searchParams.set('session', ses.id);
  } else {
    u.searchParams.set('server', server); u.searchParams.set('room', room); u.searchParams.set('game', gameId);
    u.searchParams.set('seats', String(seats)); u.searchParams.set('session', ses.id);
  }
  location.href = u.toString();
}

function clearFullTimer(): void { if (fullTimer !== undefined) { clearTimeout(fullTimer); fullTimer = undefined; } }

// ------------------------------------------------------------------ LOCAL / AI ROOM
function initLocal(): void {
  const saved = (() => { try { return JSON.parse(localStorage.getItem('easy-engine:localroom:' + room) || 'null'); } catch { return null; } })();
  localState = saved && Array.isArray(saved.joined) && saved.joined.length === seats ? saved : { seats, joined: new Array(seats).fill(null), activeSeat: 0 };
  if (mode === 'ai') {
    // single-player vs AI: seat 0 = you, every other seat = heuristic AI
    const bots: (string | null)[] = new Array(seats).fill(null);
    localState!.joined = new Array(seats).fill(null);
    localState!.joined[0] = activeSession().name;
    for (let i = 1; i < seats; i++) { bots[i] = 'heuristic'; localState!.joined[i] = AI_NAME; }
    localState!.bots = bots;
    localState!.activeSeat = 0;
    renderLocalSeats();
    // single-player starts immediately (all seats are filled)
    fullTimer = window.setTimeout(() => goGame(), 350);
    return;
  }
  const ses = activeSession();
  if (!localState!.joined.some((n) => n === ses.name)) {
    const first = localState!.joined.findIndex((n) => n === null);
    if (first >= 0) localState!.joined[first] = ses.name;
  }
  renderLocalSeats();
}
function renderLocalSeats(): void {
  if (!localState) return;
  seatsEl.innerHTML = '';
  localState.joined.forEach((n, i) => {
    const el = document.createElement('div');
    const isBot = !!localState!.bots?.[i];
    el.className = 'seat-chip' + (n !== null ? ' joined' : ' empty') + (isBot ? ' bot' : '');
    el.innerHTML = `<span class="n">${i + 1}</span><span class="nm">${n !== null ? escapeHtml(n) : '空位'}</span>${isBot ? '<span class="tag">AI</span>' : ''}`;
    if (mode !== 'ai' && n === null) {
      el.classList.add('clickable');
      el.onclick = () => {
        const st = loadSessions();
        const name = (prompt(`加入座位 ${i + 1} 的玩家名字`, `玩家${st.list.length + 1}`) || '').trim();
        if (!name) return;
        createSession(name, false);
        localState!.joined[i] = name;
        renderLocalSeats();
      };
    }
    seatsEl.appendChild(el);
  });
  const joined = localState.joined.filter((x) => x !== null).length;
  statusEl.textContent = joined >= seats ? (mode === 'ai' ? '单机对战 AI · 即将开始' : '人齐了，可以开始！') : `等待玩家加入… ${joined}/${seats}`;
  actionsEl.innerHTML = '';
  const startBtn = document.createElement('button');
  startBtn.className = 'btn btn--primary btn--lg'; startBtn.id = 'startBtn';
  startBtn.textContent = joined >= seats ? '开始游戏' : `还差 ${seats - joined} 人`;
  startBtn.disabled = joined < seats || started;
  startBtn.onclick = () => goGame();
  actionsEl.appendChild(startBtn);
  if (mode !== 'ai' && joined >= seats && !started && !navigating) { clearFullTimer(); fullTimer = window.setTimeout(() => goGame(), 900); }
}

// ------------------------------------------------------------------ ONLINE ROOM
function renderOnlineSeats(): void {
  if (!members.length) return;
  seatsEl.innerHTML = '';
  for (const m of members) {
    const el = document.createElement('div');
    const isBot = !!m.bot;
    const canAddAi = isHost && !m.joined;
    const canRemoveAi = isHost && isBot;
    el.className = 'seat-chip' + (m.joined ? ' joined' : ' empty') + (isBot ? ' bot' : '') + (m.seat === mySeat ? ' me' : '');
    el.dataset.seat = String(m.seat);
    let nameHtml: string;
    if (m.joined) nameHtml = escapeHtml(m.name);
    else nameHtml = canAddAi ? '＋ 添加 AI' : '空位';
    el.innerHTML = `<span class="n">${m.seat + 1}</span><span class="nm">${nameHtml}</span>`
      + (m.seat === mySeat ? '<span class="tag me">你</span>' : '')
      + (m.host ? '<span class="tag host">房主</span>' : '')
      + (isBot ? `<span class="tag ai">AI</span>` : '')
      + (m.joined && !isBot && !m.online ? '<span class="dot"></span>' : '')
      + (m.joined && !isBot && m.online ? '<span class="dot on"></span>' : '')
      + (canRemoveAi ? '<span class="tag rm" title="移除 AI">✕</span>' : '');
    if (canAddAi) { el.classList.add('clickable', 'add-ai'); el.onclick = () => { net?.send({ type: 'addBot', bot: 'heuristic', seat: m.seat }); }; }
    else if (canRemoveAi) { el.classList.add('clickable', 'rm-ai'); el.onclick = () => { net?.send({ type: 'removeBot', seat: m.seat }); }; }
    seatsEl.appendChild(el);
  }
  const joined = members.filter((m) => m.joined).length;
  const full = joined >= seats;
  statusEl.textContent = full ? '人齐了，可以开始！' : `等待玩家加入… ${joined}/${seats}${isHost ? '（点空位可添加 AI）' : ''}`;
  actionsEl.innerHTML = '';
  if (isHost && joined < seats) {
    const addAll = document.createElement('button');
    addAll.className = 'btn btn--soft'; addAll.id = 'addAiBtn';
    addAll.textContent = '＋ 添加 AI 补位';
    addAll.onclick = () => {
      const empty = members.find((m) => !m.joined);
      if (empty) net?.send({ type: 'addBot', bot: 'heuristic', seat: empty.seat });
    };
    actionsEl.appendChild(addAll);
  }
  const startBtn = document.createElement('button');
  startBtn.className = 'btn btn--primary btn--lg'; startBtn.id = 'startBtn';
  startBtn.textContent = full ? '开始游戏' : `还差 ${seats - joined} 人`;
  startBtn.disabled = !full || started;
  startBtn.onclick = () => goGame();
  actionsEl.appendChild(startBtn);
  if (full && !started && !navigating) { clearFullTimer(); fullTimer = window.setTimeout(() => goGame(), 900); }
  else if (!full) clearFullTimer();
}

function bindInvite(): void {
  const inv = inviteUrl();
  inviteEl.innerHTML = `<input class="inp" id="inviteInput" readonly value="${escapeHtml(inv)}"/><button class="btn btn--sm" id="copyInvite">复制</button>`;
  const copyBtn = $('copyInvite') as HTMLButtonElement;
  copyBtn.onclick = async () => {
    try { await navigator.clipboard.writeText(inv); copyBtn.textContent = '已复制'; }
    catch {
      const inp = $('inviteInput') as HTMLInputElement; inp.select();
      try { document.execCommand('copy'); copyBtn.textContent = '已复制'; } catch { /* */ }
    }
    setTimeout(() => { copyBtn.textContent = '复制'; }, 1500);
  };
  void qrEl;
}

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
        mySeat = typeof st.seat === 'number' ? st.seat : mySeat;
        if (typeof st.host === 'boolean') isHost = st.host;
        else if (typeof st.seat === 'number') isHost = st.seat === 0;
        if (st.token) setToken(ses.id, server, room, st.token);
        codeEl.textContent = room;
        bindInvite();
        statusEl.textContent = '已加入房间，等待玩家…';
        return;
      }
      if (st.type === 'room') {
        members = st.members || [];
        if (typeof st.host === 'number' && mySeat >= 0) isHost = mySeat === st.host;
        renderOnlineSeats();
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
  const titleEl = document.getElementById('title');
  const subEl = document.getElementById('subtitle');
  const big = document.getElementById('bigIcon'); if (big) big.innerHTML = iconSvg(meta.icon);
  const who = document.getElementById('who'); if (who) who.textContent = '角色：' + activeSession().name;
  if (mode === 'local' || mode === 'ai') {
    if (titleEl) titleEl.textContent = mode === 'ai' ? '单机打 AI' : meta.title;
    if (subEl) subEl.textContent = mode === 'ai' ? '你 vs 启发式 AI' : '本地房间（同机多人）';
    ($('inviteRow') as HTMLElement).classList.add('hidden');
    ($('queueBox') as HTMLElement).classList.add('hidden');
    codeEl.textContent = room || (room = (mode === 'ai' ? 'ai-' : 'local-') + Math.random().toString(36).slice(2, 6));
    ($('codeLabel') as HTMLElement).textContent = mode === 'ai' ? '对局' : '房间号';
    initLocal();
  } else if (mode === 'match') {
    if (titleEl) titleEl.textContent = meta.title;
    if (subEl) subEl.textContent = '匹配队列';
    ($('inviteRow') as HTMLElement).classList.add('hidden');
    codeEl.textContent = '匹配中';
    seatsEl.innerHTML = '';
    (actionsEl as HTMLElement).innerHTML = '';
    (document.getElementById('queueBox') as HTMLElement).classList.remove('hidden');
    initMatch();
  } else {
    if (titleEl) titleEl.textContent = meta.title;
    if (subEl) subEl.textContent = '多人房间 · 复制链接邀请朋友';
    (document.getElementById('queueBox') as HTMLElement).classList.add('hidden');
    if (create || !room) room = room || 'room-' + Math.random().toString(36).slice(2, 6);
    codeEl.textContent = room;
    bindInvite();
    // placeholder seat layout until the server sends the room roster (works even if the server is unreachable)
    members = Array.from({ length: seats }, (_, i) => ({ seat: i, name: `P${i + 1}`, online: false, joined: false }));
    isHost = create;
    renderOnlineSeats();
    initOnline();
  }
}
init();
