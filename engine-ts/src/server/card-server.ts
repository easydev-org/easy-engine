// Authoritative card-battle server (Node + TypeScript). Imports the SAME unit-tested rules the client
// uses (`cardrules.ts`, compiled to dist), so there is no rule duplication and no rule drift between
// client and server — the P1 deliverable of the "frontend + backend both TypeScript" path.
//
// Protocol (JSON over WebSocket):
//   client -> server: { type: 'play', uid }        play the hand card with that uid
//                     { type: 'end' }              end the player's turn (AI resolves)
//                     { type: 'restart' }          restart after game over
//                     { type: 'hello' }            (re)request current state
//   server -> client: { type: 'state', <snapshot> } authoritative snapshot after every change
//   server -> client: { type: 'error', reason }     a rejected move
//
// Run: node dist/server/card-server.js   (after `npm run build`). Env: PORT (default 8093).
import { WebSocketServer } from 'ws';
import http from 'node:http';
import {
  newGame, playMinion, castDamage, castHeal, attack, enemyTurn, winner,
  type Side, type Minion,
} from '../cardrules.js';

/** Serializable view of one side (what the client needs to render). */
function view(side: Side) {
  return {
    hp: side.hp, mana: side.mana, maxmana: side.maxmana,
    hand: side.hand.map((c) => ({ uid: c.uid, name: c.name, cost: c.cost, kind: c.kind, atk: c.atk, hp: c.hp, dmg: c.dmg, heal: c.heal, color: c.color })),
    board: side.board.map((m: Minion) => ({ uid: m.uid, name: m.name, atk: m.atk, hp: m.hp, color: m.color, exhausted: m.exhausted })),
    deck: side.deck.length,
  };
}

function snapshot(g: { player: Side; enemy: Side }, turn: 'player' | 'enemy', over: 'win' | 'lose' | undefined) {
  return { type: 'state', turn, over, player: view(g.player), enemy: view(g.enemy) };
}

/** One authoritative match. All mutations go through cardrules; clients only send intents. */
export function createMatch() {
  let game = newGame();
  let turn: 'player' | 'enemy' = 'player';
  let over: 'win' | 'lose' | undefined = undefined;

  const checkOver = () => { const w = winner(game.player, game.enemy); if (w) over = w; };

  /** Apply a client intent; returns an error string if rejected, else undefined. */
  function apply(msg: { type?: string; uid?: number; attacker?: number; target?: number | 'hero' }): string | undefined {
    if (over) {
      if (msg.type === 'restart') { game = newGame(); turn = 'player'; over = undefined; return undefined; }
      return 'game over';
    }
    if (msg.type === 'hello') return undefined;
    if (msg.type === 'play') {
      if (turn !== 'player') return 'not your turn';
      const card = game.player.hand.find((c) => c.uid === msg.uid);
      if (!card) return 'no such card';
      if (card.cost > game.player.mana) return 'not enough mana';
      if (card.kind === 'minion') { if (!playMinion(game.player, card.uid, 0)) return 'cannot play'; }
      else if (card.heal !== undefined) { if (!castHeal(game.player, card.uid)) return 'cannot heal'; }
      else {
        // damage spell: server picks the target (first enemy minion, else enemy hero) — authoritative
        const target = game.enemy.board.length > 0 ? { type: 'minion' as const, minion: game.enemy.board[0]! } : { type: 'hero' as const };
        if (!castDamage(game.player, game.enemy, card.uid, target)) return 'cannot cast';
      }
      checkOver();
      return undefined;
    }
    if (msg.type === 'attack') {
      if (turn !== 'player') return 'not your turn';
      const atk = game.player.board.find((m) => m.uid === msg.attacker);
      if (!atk) return 'no such minion';
      if (atk.exhausted) return 'minion exhausted';
      const target = msg.target === 'hero' || game.enemy.board.length === 0
        ? { type: 'hero' as const }
        : (() => { const m = game.enemy.board.find((x) => x.uid === msg.target) ?? game.enemy.board[0]!; return { type: 'minion' as const, minion: m }; })();
      if (!attack(game.player, game.enemy, atk, target)) return 'cannot attack';
      checkOver();
      return undefined;
    }
    if (msg.type === 'end') {
      if (turn !== 'player') return 'not your turn';
      turn = 'enemy';
      for (const m of game.player.board) m.exhausted = false;
      enemyTurn(game.enemy, game.player, 0);
      game.player.maxmana = Math.min(10, game.player.maxmana + 1); game.player.mana = game.player.maxmana;
      if (game.player.deck.length && game.player.hand.length < 7) game.player.hand.push(game.player.deck.pop()!);
      turn = 'player';
      checkOver();
      return undefined;
    }
    return 'unknown move';
  }

  return { apply, snap: () => snapshot(game, turn, over) };
}

/** Start a WebSocket server. Each connection owns one authoritative match. */
export function startServer(port = Number(process.env.PORT) || 8093) {
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('card server\n'); });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (sock) => {
    const match = createMatch();
    const push = () => { try { sock.send(JSON.stringify(match.snap())); } catch { /* ignore */ } };
    push();
    sock.on('message', (buf) => {
      let msg: { type?: string; uid?: number };
      try { msg = JSON.parse(buf.toString()); } catch { sock.send(JSON.stringify({ type: 'error', reason: 'bad json' })); return; }
      const err = match.apply(msg);
      if (err) sock.send(JSON.stringify({ type: 'error', reason: err }));
      push();
    });
  });
  server.listen(port, '0.0.0.0', () => console.log('card server on :' + port));
  return { server, wss };
}

// Auto-start when run directly.
const isMain = typeof process !== 'undefined' && process.argv[1] && process.argv[1].endsWith('card-server.js');
if (isMain) startServer();
