// P3 — LAN discovery FALLBACK. mDNS multicast is blocked on many phones / enterprise Wi-Fi, so besides the
// automatic `discoverLanHosts`, the host must offer manual paths:
//   1) a join URL / QR code (scan with any phone camera) — built from the host's LAN IP + port
//   2) a typed IP:port entry
// This module builds those strings/QRs from the host side (so the host UI can show a QR) and parses a guest's
// manual entry back into a WebSocket URL. It is transport data only — no engine, no network calls.
import { qrToSVG, qrMatrix } from './qr.js';

/** Build the WebSocket URL a guest connects to. */
export function joinUrl(host: string, port: number, opts: { game?: string; room?: string; secure?: boolean } = {}): string {
  const scheme = opts.secure ? 'wss' : 'ws';
  const qs = new URLSearchParams();
  if (opts.game) qs.set('game', opts.game);
  if (opts.room) qs.set('room', opts.room);
  const tail = qs.toString();
  return `${scheme}://${host}:${port}/${tail ? '?' + tail : ''}`;
}

/** A "deep link" URL that also carries a page hint for a browser guest (e.g. opening a games.html). */
export function guestPageUrl(pageUrl: string, host: string, port: number, opts: { game?: string; room?: string } = {}): string {
  const u = new URL(pageUrl);
  u.searchParams.set('server', joinUrl(host, port, {}));
  if (opts.game) u.searchParams.set('game', opts.game);
  if (opts.room) u.searchParams.set('room', opts.room);
  return u.toString();
}

/** QR module matrix for the join URL (guests scan it). */
export function joinQR(host: string, port: number, opts: { game?: string; room?: string } = {}) {
  return qrMatrix(joinUrl(host, port, opts));
}
/** Ready-to-embed SVG of the join QR. */
export function joinQRSvg(host: string, port: number, opts: { game?: string; room?: string; size?: number } = {}): Promise<string> {
  return qrToSVG(joinUrl(host, port, opts), { size: opts.size });
}

/** Parse a guest's manual entry ("192.168.1.5:8096", "ws://h:8080/", "h:8080?game=x") into a WS URL. */
export function parseManualEntry(input: string, defaultPort = 8096): string {
  let s = input.trim();
  if (!s) throw new Error('empty address');
  // already a URL
  if (/^wss?:\/\//i.test(s)) return s;
  let host = s; let port: number | undefined; let rest = '';
  const qi = s.indexOf('?');
  if (qi >= 0) { rest = s.slice(qi); s = s.slice(0, qi); }
  const m = /^(.*?):(\d+)$/.exec(s);
  if (m) { host = m[1]!; port = Number(m[2]); } else { host = s; }
  return `ws://${host}:${port ?? defaultPort}/${rest}`;
}

/** Enumerate this machine's non-internal IPv4 addresses (Node) so the host can show real LAN IPs. */
export function lanAddresses(): string[] {
  // dynamic import keeps the browser bundle free of node:os
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const os = requireNodeOs();
    if (!os) return [];
    const out: string[] = [];
    for (const [name, list] of Object.entries(os.networkInterfaces() as Record<string, { family: string | number; internal: boolean; address: string }[]>)) {
      void name;
      for (const a of list ?? []) if ((a.family === 'IPv4' || a.family === 4) && !a.internal) out.push(a.address);
    }
    return out;
  } catch { return []; }
}
function requireNodeOs(): { networkInterfaces(): Record<string, { family: string | number; internal: boolean; address: string }[]> } | null {
  if (typeof process === 'undefined' || !process.versions?.node) return null;
  // indirect require so bundlers don't try to resolve node:os for the browser build
  const req = (globalThis as unknown as { require?: (m: string) => unknown }).require;
  if (req) return req('os') as never;
  return null;
}
