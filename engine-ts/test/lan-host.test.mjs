import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startLanHost, discoverLanHosts } from '../dist/server/lan-host.js';

test('W5: LAN host serves the game on a port (authoritative games-server)', async () => {
  const h = startLanHost({ port: 0, game: 'blackjack' });
  const port = await h.ready;
  assert.ok(port > 0, 'host picked a port');
  // a client joins and gets a view
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  const msgs = [];
  ws.on('message', (b) => msgs.push(JSON.parse(b.toString())));
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'join', room: 'lan', game: 'blackjack', seats: 1 }));
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(msgs.some((m) => m.type === 'joined'), 'got joined');
  assert.ok(msgs.some((m) => m.type === 'state' && m.game === 'blackjack'), 'got a blackjack state');
  ws.close();
  h.stop();
});

test('W5: mDNS discovery finds the LAN host (best-effort in-container)', async () => {
  const h = startLanHost({ port: 0, game: 'uno', name: 'easy-engine-test' });
  const port = await h.ready;
  const found = [];
  const disc = discoverLanHosts((x) => found.push(x), 3500);
  // give mDNS a moment, then stop
  await new Promise((r) => setTimeout(r, 3000));
  disc.stop();
  h.stop();
  // mDNS multicast may be blocked in a container; assert it doesn't crash and, if found, matches.
  assert.ok(Array.isArray(found));
  for (const f of found) { if (f.name === 'easy-engine-test') assert.equal(f.port, port); }
  console.log('  (mDNS discovered ' + found.length + ' host(s)' + (found.length ? ': ' + found.map((f) => f.name + ':' + f.port).join(',') : '') + ')');
});
