// Registers ALL built-in TS game modules. This is used by the RULE tests (the parity oracle and per-game
// rule assertions). The shipped SERVER does NOT use this — it hosts .wasm packs only (see games-server.ts).
// Keeping it separate makes the boundary explicit: tests exercise the TS rules; production runs .wasm.
import './blackjack.js';
import './uno.js';
import './loveletter.js';
import './gofish.js';
import './doudizhu.js';
import './holdem.js';
import './sanguosha.js';
import './hearthstone.js';
import './autochess.js';
import './werewolf.js';
import './gomoku.js';
import './reversi.js';
import './connect4.js';
import './xiangqi.js';
import './chess.js';
