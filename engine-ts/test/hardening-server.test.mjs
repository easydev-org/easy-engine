import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { connect } from './_wire.mjs';

// P4: over the REAL server — a flood of intents is rate-limited, and the audit endpoint reports the
// rejection summary. Uses a wasm pack as the game.
const dir = mkdtempSync(path.join(tmpdir(), 'hpacks-'));
copyFileSync(new URL('../../wasm-poc/blackjack.wasm', import.meta.url), path.join(dir, 'hbj.wasm'));
writeFileSync(path.join(dir, 'hbj.meta.json'), JSON.stringify({ id: 'hbj', title: 'Hardened BJ', minSeats: 1, maxSeats: 4 }));
process.env.GAMES_PACK_DIR = dir;
process.env.RATE_BURST = '3';
process.env.RATE_PER_SEC = '0'; // no refill → deterministic exhaustion

const { registerWasmPacks } = await import('../dist/cardengine/games/wasm-registry.js');
await registerWasmPacks(dir);
const { createGamesServer } = await import('../dist/server/games-server.js');

const waitFor = async (fn, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 40)); } return false; };

test('P4: intent flooding is rate-limited; audit endpoint reports rejections', async () => {
  const srv = createGamesServer(0);
  await srv.ready;
  const port = srv.server.address().port;
  const c = connect(port);
  await c.open();
  c.send({ type: 'join', room: 'hr', game: 'hbj', seats: 1 });
  await waitFor(() => c.msgs.some((m) => m.type === 'joined'));
  for (let i = 0; i < 20; i++) c.intent({ type: 'stand' });
  await waitFor(() => c.msgs.filter((m) => m.type === 'error' && /rate limited/.test(m.reason)).length > 0);
  const limited = c.msgs.filter((m) => m.type === 'error' && /rate limited/.test(m.reason)).length;
  assert.ok(limited > 0, `got rate-limit rejections (${limited})`);
  c.send({ type: 'audit' });
  assert.ok(await waitFor(() => c.msgs.some((m) => m.type === 'audit')), 'audit endpoint responded');
  const audit = c.msgs.find((m) => m.type === 'audit');
  assert.ok(audit.rejections >= 1, `audit shows ${audit.rejections} rejections`);
  c.ws.close(); srv.wss.clients.forEach((x) => x.close()); srv.server.close();
});
