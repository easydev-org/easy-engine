// SESSIONS — a player can keep several local identities ("sessions") and play as any of them. Each session
// has its own display name and its own per-room seat tokens (so one browser can hold several seats in the
// same room, or one seat in each of several rooms). Used for friend battles on one device and for
// self-simulation (playing every seat).
//
// Stored in localStorage: easy-engine:sessions = { active: string, list: [{id, name}] }, and each session's
// room tokens under easy-engine:seat:<session>:<server>:<room> (so switching session/reseating never clashes).
export interface Session { id: string; name: string }
interface SessionStore { active: string; list: Session[] }
const KEY = 'easy-engine:sessions';
const sel = () => new URLSearchParams(typeof location !== 'undefined' ? location.search : '');

function rid(): string { return 's' + Math.random().toString(36).slice(2, 8); }

export function loadSessions(): SessionStore {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    if (raw) { const s = JSON.parse(raw) as SessionStore; if (s && Array.isArray(s.list) && s.list.length) return s; }
  } catch { /* */ }
  // migrate a pre-existing single identity if any, else create one
  const s: SessionStore = { active: rid(), list: [{ id: '', name: '玩家' }] };
  s.list[0]!.id = s.active;
  saveSessions(s);
  return s;
}
export function saveSessions(s: SessionStore): void { try { if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* */ } }

export function activeSession(): Session { const s = loadSessions(); return s.list.find((x) => x.id === s.active) ?? s.list[0]!; }

/** Create a new session (e.g. "朋友1") and optionally make it active. */
export function createSession(name?: string, makeActive = true): Session {
  const s = loadSessions();
  const ses: Session = { id: rid(), name: (name || `玩家${s.list.length + 1}`).slice(0, 16) };
  s.list.push(ses);
  if (makeActive) s.active = ses.id;
  saveSessions(s);
  return ses;
}

export function renameSession(id: string, name: string): void {
  const s = loadSessions(); const ses = s.list.find((x) => x.id === id); if (ses) ses.name = name.slice(0, 16); saveSessions(s);
}

export function selectSession(id: string): void { const s = loadSessions(); if (s.list.some((x) => x.id === id)) { s.active = id; saveSessions(s); } }

export function deleteSession(id: string): void {
  const s = loadSessions(); if (s.list.length <= 1) return;
  s.list = s.list.filter((x) => x.id !== id);
  if (s.active === id) s.active = s.list[0]!.id;
  saveSessions(s);
}

/** Per-session seat token for a server+room, so each session holds its own seat. */
export function tokenKey(sessionId: string, server: string, room: string): string { return `easy-engine:seat:${sessionId}:${server}:${room}`; }
export function getToken(sessionId: string, server: string, room: string): string | undefined { try { return localStorage.getItem(tokenKey(sessionId, server, room)) || undefined; } catch { return undefined; } }
export function setToken(sessionId: string, server: string, room: string, token: string): void { try { localStorage.setItem(tokenKey(sessionId, server, room), token); } catch { /* */ } }
