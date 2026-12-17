// W5 — LAN host: run an authoritative game on THIS machine and advertise it via mDNS so other devices on
// the same network can find and join it with zero configuration. Others connect with the existing
// RemoteHost/games-server protocol; the host just happens to be on the LAN, not the cloud.
//
//   host:  advertise _cardgame._tcp on port P, serve the game (createGamesServer on P)
//   join:  discover _cardgame._tcp -> get {host, port} -> RemoteHost(ws://host:port/)
import { createGamesServer } from './games-server.js';
import '../cardengine/games/blackjack.js';
import '../cardengine/games/uno.js';
import Bonjour from 'bonjour-service';

export interface LanHostOpts { port?: number; game?: string; name?: string }

/** Start a LAN host: authoritative games-server + mDNS advertisement. Returns handles to stop it. */
export function startLanHost(opts: LanHostOpts = {}) {
  const port = opts.port ?? 0;
  const { server, wss, rooms } = createGamesServer(port);
  const bonjour = new Bonjour();
  let service: { stop?: (cb?: () => void) => void } | undefined;
  let actualPort = 0;
  const ready = new Promise<number>((resolve) => {
    server.on('listening', () => {
      actualPort = (server.address() as { port: number }).port;
      service = bonjour.publish({
        name: opts.name ?? 'easy-engine-cardgame',
        type: 'cardgame',
        port: actualPort,
        txt: { game: opts.game ?? 'blackjack', protocol: 'websocket' },
      }) as unknown as { stop?: (cb?: () => void) => void };
      resolve(actualPort);
    });
  });
  const stop = () => {
    try { service?.stop?.(); } catch { /* ignore */ }
    try { bonjour.destroy(); } catch { /* ignore */ }
    wss.clients.forEach((c) => c.close());
    server.close();
  };
  return { server, wss, ready, stop, get port() { return actualPort; } };
}

/** Discover LAN hosts advertising _cardgame._tcp. Returns a stop handle; found hosts stream via cb. */
export function discoverLanHosts(cb: (host: { name: string; host: string; port: number; game?: string }) => void, timeoutMs = 4000) {
  const bonjour = new Bonjour();
  const browser = bonjour.find({ type: 'cardgame' }, (svc: { name: string; host?: string; addresses?: string[]; port: number; txt?: Record<string, string> }) => {
    const host = svc.host || (svc.addresses && svc.addresses[0]) || 'localhost';
    cb({ name: svc.name, host, port: svc.port, ...(svc.txt?.game ? { game: svc.txt.game } : {}) });
  });
  const timer = setTimeout(() => { try { browser.stop(); } catch { /* */ } try { bonjour.destroy(); } catch { /* */ } }, timeoutMs);
  (timer as unknown as { unref?: () => void }).unref?.();
  return { stop: () => { clearTimeout(timer); try { browser.stop(); } catch { /* */ } try { bonjour.destroy(); } catch { /* */ } } };
}

const isMain = typeof process !== 'undefined' && !!process.argv[1] && /(^|\/)lan-host\.(js|cjs|ts)$/.test(process.argv[1]);
if (isMain) {
  const h = startLanHost({ port: Number(process.env.PORT) || 0, game: process.env.GAME || 'blackjack' });
  h.ready.then((p) => console.log('LAN host on port ' + p + ' (advertising _cardgame._tcp)'));
}
