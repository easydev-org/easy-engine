// Network demo: connects the engine's NetClient to a server, sends a move, shows authoritative state.
// Used by the e2e network round-trip test (server run in the harness). ?server=ws://... to point it.
import { NetClient } from './net.js';

const hint = document.getElementById('hint')!;
const url = new URLSearchParams(location.search).get('server') || 'ws://127.0.0.1:9/net';
hint.textContent = `connecting to ${url} …`;

const client = new NetClient(url, {
  onOpen: () => { hint.textContent = 'connected — sending move'; client.send({ type: 'play', card: 'Fireball' }); },
  onState: (state) => { (window as unknown as { __netState: unknown }).__netState = state; hint.textContent = 'state: ' + JSON.stringify(state); },
  onError: () => { hint.textContent = 'error'; },
});

(window as unknown as { __net: unknown }).__net = {
  get open() { return client.open; },
  get state() { return client.state; },
  send(move: Record<string, unknown>) { return client.send(move); },
  connect() { client.connect(); },
  get hint() { return hint.textContent; },
};

client.connect();
