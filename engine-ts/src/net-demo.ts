// Network demo: connects the engine's NetClient to the authoritative card server and plays a move.
// Used by the e2e online-match test (the *real* compiled card-server is launched by the harness).
// ?server=ws://... to point at a specific server.
import { NetClient } from './net.js';

const hint = document.getElementById('hint')!;
const url = new URLSearchParams(location.search).get('server') || 'ws://127.0.0.1:9/net';
hint.textContent = `connecting to ${url} …`;

let opens = 0, closes = 0, errors = 0;
const client = new NetClient(url, {
  onOpen: () => { opens++; hint.textContent = 'connected'; client.send({ type: 'join', room: new URLSearchParams(location.search).get('room') || 'default' }); },
  onClose: () => { closes++; },
  onState: (state) => { (window as unknown as { __netState: unknown }).__netState = state; hint.textContent = 'state'; },
  onError: () => { errors++; hint.textContent = 'error'; },
});

(window as unknown as { __net: unknown }).__net = {
  get open() { return client.open; },
  get state() { return client.state; },
  /** play the first AFFORDABLE card from the authoritative hand; returns the uid sent or false. */
  playFirst() {
    const st = client.state as { player?: { hand?: Array<{ uid: number; kind: string; cost: number }>; mana?: number } } | undefined;
    const hand = st?.player?.hand ?? [];
    const mana = st?.player?.mana ?? 0;
    const card = hand.find((c) => c.cost <= mana) ?? hand.find((c) => c.kind === 'minion');
    if (!card) return false;
    return client.send({ type: 'play', uid: card.uid }) ? card.uid : false;
  },
  endTurn() { return client.send({ type: 'end' }); },
  send(move: Record<string, unknown>) { return client.send(move); },
  connect() { client.connect(); },
  close() { client.close(); },
  get opens() { return opens; },
  get closes() { return closes; },
  get errors() { return errors; },
  get hint() { return hint.textContent; },
};

client.connect();
