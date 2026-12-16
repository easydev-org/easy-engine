// Load test: spin up the 三国杀 server in-process, open N clients across M rooms, hammer it with
// intents, and report throughput + latency. Exits non-zero on high error rate / p95.
//
// Run: node e2e/loadtest.mjs [clients=40] [rooms=10] [messagesPerClient=20]
// Env: LOAD_MAX_P95_MS (default 250), LOAD_MAX_ERROR_RATE (default 0.01)
import WebSocket from 'ws';
import http from 'node:http';
process.env.SG_LOG = process.env.SG_LOG || 'off';
const { startServer, setLimits } = await import('../dist/server/ss-server.js');

const CLIENTS = Number(process.argv[2]) || 40;
const ROOMS = Number(process.argv[3]) || 10;
const MSGS = Number(process.argv[4]) || 20;
const MAX_P95 = Number(process.env.LOAD_MAX_P95_MS) || 250;
const MAX_ERR = Number(process.env.LOAD_MAX_ERROR_RATE) || 0.01;

setLimits({ maxActions: 1_000_000, maxRooms: 100000 });
process.env.SG_LOG = 'off';

function connect(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
    const waiters = [];
    ws.on('message', (b) => { const m = JSON.parse(b.toString()); for (const w of waiters.slice()) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); clearTimeout(w.t); w.res(m); } });
    ws.on('error', reject);
    ws.on('open', () => resolve({
      ws,
      next: (pred, ms = 5000) => new Promise((res, rej) => { const t = setTimeout(() => { const i = waiters.findIndex((w) => w.t === t); if (i >= 0) waiters.splice(i, 1); rej(new Error('timeout')); }, ms); waiters.push({ pred, res, rej, t }); }),
      send: (o) => ws.send(JSON.stringify(o)),
    }));
  });
}

async function main() {
  const { server, wss } = startServer(0);
  await new Promise((r) => server.on('listening', r));
  const port = server.address().port;
  const clients = [];
  const lat = [];
  let ok = 0, err = 0;

  try {
    for (let i = 0; i < CLIENTS; i++) {
      const c = await connect(port);
      clients.push(c);
      c.send({ type: 'join', room: `load-${i % ROOMS}` });
      await c.next((m) => m.type === 'joined');
    }
    const startedAt = Date.now();
    await Promise.all(clients.map(async (c, idx) => {
      for (let a = 0; a < MSGS; a++) {
        const t0 = performance.now();
        const p = c.next((m) => m.type === 'state' || m.type === 'delta' || m.type === 'log', 5000);
        // alternate: end-turn (a real accepted action -> always produces a state/delta) and sync
        if (a % 2 === 0) c.send({ type: 'end' }); else c.send({ type: 'sync', since: 0 });
        try { await p; lat.push(performance.now() - t0); ok++; } catch { err++; }
      }
    }));
    const elapsed = Date.now() - startedAt;

    const metrics = await new Promise((res) => http.get(`http://127.0.0.1:${port}/metrics`, (r) => { let d = ''; r.on('data', (x) => d += x); r.on('end', () => res(JSON.parse(d))); }));
    lat.sort((x, y) => x - y);
    const pct = (p) => lat[Math.floor(lat.length * p)] || 0;
    const total = ok + err;
    const rps = total / (elapsed / 1000);
    const errRate = total ? err / total : 0;

    console.log(`load: clients=${CLIENTS} rooms=${ROOMS} msgs/client=${MSGS} total=${total}`);
    console.log(`  throughput: ${rps.toFixed(1)} ops/s over ${elapsed}ms`);
    console.log(`  latency: p50 ${pct(0.5).toFixed(1)}ms  p95 ${pct(0.95).toFixed(1)}ms  p99 ${pct(0.99).toFixed(1)}ms`);
    console.log(`  errors: ${err}/${total} (${(errRate * 100).toFixed(2)}%)`);
    console.log(`  metrics: rooms=${metrics.rooms} connections=${metrics.connections} msgs=${metrics.messagesTotal} accepted=${metrics.actionsAccepted}`);

    const fail = pct(0.95) > MAX_P95 || errRate > MAX_ERR;
    console.log(fail ? `FAIL: p95 ${pct(0.95).toFixed(0)}ms (max ${MAX_P95}) or err ${(errRate * 100).toFixed(2)}%` : 'PASS');
    for (const c of clients) c.ws.close();
    wss.clients.forEach((c) => c.close());
    server.close();
    process.exit(fail ? 1 : 0);
  } catch (e) {
    console.error('load test error:', e);
    for (const c of clients) { try { c.ws.close(); } catch { /* ignore */ } }
    server.close();
    process.exit(1);
  }
}

main();
