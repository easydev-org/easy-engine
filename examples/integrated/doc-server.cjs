// Minimal collaborative document server: one scene document, GET/POST + SSE broadcast.
// This is the "server-side document model" (§4): the phone and desktop are thin clients that
// GET the doc, POST edits, and receive others' edits over SSE. No CRDT yet — last-write-wins on
// the whole doc, with a version counter so clients can ignore echoes. Good enough for one editor
// at a time; a CRDT swap later keeps this HTTP/SSE contract.
const http = require('http');
const fs = require('fs');
const path = require('path');

const SCENE_FILE = path.join(__dirname, 'level1.scene');
let doc = fs.readFileSync(SCENE_FILE, 'utf8');
let version = 1;
const clients = new Set(); // SSE response objects

function broadcast() {
  const msg = `data: ${JSON.stringify({ version })}\n\n`;
  for (const c of clients) { try { c.write(msg); } catch {} }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  // CORS so the page can be served from any origin (e.g. the static server) during dev.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  if (url.pathname === '/doc' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ version, text: doc }));
  }
  if (url.pathname === '/doc' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      try {
        const { text } = JSON.parse(body);
        if (typeof text === 'string') { doc = text; version++; broadcast(); }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version }));
      } catch (e) {
        res.writeHead(400); res.end('bad');
      }
    });
    return;
  }
  if (url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify({ version })}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  res.writeHead(404); res.end('not found');
});

const PORT = process.env.DOC_PORT || 8090;
server.listen(PORT, '0.0.0.0', () => console.log('doc server on :' + PORT + ' serving ' + SCENE_FILE));
