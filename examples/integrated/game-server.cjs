// Reference game server: authoritative state, broadcasts JSON over WebSocket; clients send moves.
// This is a *stub* to prove the frontend network-client path (real rules live server-side).
// Protocol:
//   server -> client: {type:"state", turn, board:[{id,hp}], hand:[...], score}
//   client -> server: {type:"play", card}   (server appends a board minion / updates score)
const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.GPORT || 8092;
const state = { turn: 1, score: 0, board: [], hand: ['Fireball', 'Shield', 'Heal'] };
const clients = new Set();

function broadcast() {
  const msg = JSON.stringify({ type: 'state', ...state });
  for (const c of clients) { if (c.readyState === 1) c.send(msg); }
}

const server = http.createServer((req, res) => { res.writeHead(200); res.end('game server\n'); });
const wss = new WebSocketServer({ server });
wss.on('connection', (sock) => {
  clients.add(sock);
  sock.send(JSON.stringify({ type: 'state', ...state }));
  sock.on('message', (buf) => {
    try {
      const m = JSON.parse(buf.toString());
      if (m.type === 'play') {
        // trivial authoritative rule: playing a card adds a minion + scores
        state.board.push({ id: state.board.length + 1, hp: 3 });
        state.score += 1;
        state.turn += 1;
        broadcast();
      }
    } catch {}
  });
  sock.on('close', () => clients.delete(sock));
});
server.listen(PORT, '0.0.0.0', () => console.log('game server on :' + PORT));
