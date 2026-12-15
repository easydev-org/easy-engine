// Minimal Yjs sync relay over WebSocket (no y-websocket server dep): keeps ONE room's document,
// applies incoming updates, and rebroadcasts them. Yjs handles concurrent-edit merging (CRDT), so
// two editors can type at once without clobbering each other. Protocol:
//   - on connect: server sends the full state (doc update) as a binary frame prefixed 0x00
//   - client sends its updates as binary frames prefixed 0x01
//   - server applies + broadcasts (0x01) to all other clients
const http = require('http');
const ws = require('ws');
const Y = require('yjs');

const PORT = process.env.YPORT || 8091;

// one shared document for the room (the scene text lives in a Y.Text under key "scene")
const doc = new Y.Doc();
const scene = doc.getText('scene');
// seed from level1.scene if the doc is empty
const fs = require('fs');
const path = require('path');
if (scene.length === 0) {
  let seed = '-- empty scene';
  try { seed = fs.readFileSync(path.join(__dirname, 'level1.scene'), 'utf8'); } catch {}
  scene.insert(0, seed);
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('yjs sync relay\n');
});
const wss = new ws.Server({ server });

function fullState() {
  return Y.encodeStateAsUpdate(doc);
}

wss.on('connection', (sock) => {
  // 1) send current full state
  const st = fullState();
  const frame = Buffer.concat([Buffer.from([0x00]), Buffer.from(st)]);
  sock.send(frame);

  // 2) on client update: apply to the shared doc, rebroadcast to others
  sock.on('message', (data) => {
    const buf = Buffer.from(data);
    if (buf.length < 1) return;
    const kind = buf[0];
    const payload = buf.subarray(1);
    if (kind === 0x01) {
      try {
        Y.applyUpdate(doc, payload);
        const out = Buffer.concat([Buffer.from([0x01]), Buffer.from(payload)]);
        for (const c of wss.clients) if (c !== sock && c.readyState === 1) c.send(out);
      } catch (e) { /* ignore malformed */ }
    }
  });
});

server.listen(PORT, '0.0.0.0', () => console.log('yjs relay on :' + PORT + ' (scene len ' + scene.length + ')'));
