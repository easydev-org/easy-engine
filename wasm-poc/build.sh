#!/bin/bash
# Build the wasm-PoC modules (W0 = ABI/protocol, W1 = deterministic core subset) and run parity vs TS.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ASC="$HERE/../engine-ts/node_modules/.bin/asc"
cd "$HERE"
echo "[1/3] W0 ABI PoC"
"$ASC" poc.ts -o poc.wasm --runtime stub --optimize >/dev/null
node poc-host.mjs poc.wasm
echo "[2/3] W1 deterministic core (rng + move/stat + shuffle)"
"$ASC" core-rng.ts -o core-rng.wasm --runtime stub --optimize --initialMemory 4 >/dev/null
echo "[3/4] W1 parity (deterministic core)"
node core-rng-parity.mjs core-rng.wasm
echo "[4/5] W2 pipeline (replacement -> raw -> trigger depth-first -> SBA) + parity"
"$ASC" core-resolve.ts -o core-resolve.wasm --runtime stub --optimize --initialMemory 16 >/dev/null
node core-resolve-parity.mjs core-resolve.wasm
echo "[5/5] W3 a real game (Blackjack) as ONE .wasm + parity"
"$ASC" blackjack.ts -o blackjack.wasm --runtime incremental --optimize --initialMemory 16 >/dev/null
node blackjack-parity.mjs blackjack.wasm
echo "[P1] UNO as one .wasm + parity"
"$ASC" uno.ts -o uno.wasm --runtime incremental --optimize --initialMemory 16 >/dev/null
node uno-parity.mjs uno.wasm
echo "[P1] Go Fish as one .wasm + parity"
"$ASC" gofish.ts -o gofish.wasm --runtime incremental --optimize --initialMemory 16 >/dev/null
node gofish-parity.mjs gofish.wasm
echo "[P1] Love Letter (2p) as one .wasm + parity"
"$ASC" loveletter.ts -o loveletter.wasm --runtime incremental --optimize --initialMemory 16 >/dev/null
node loveletter-parity.mjs loveletter.wasm
echo "[P1] 斗地主 hand engine (classify) as .wasm — 4000-hand fuzz parity"
"$ASC" doudizhu-hand.ts -o doudizhu-hand.wasm --runtime stub --optimize --initialMemory 16 >/dev/null
node doudizhu-hand-parity.mjs doudizhu-hand.wasm
echo "[P1] 斗地主 FULL ROUND as .wasm — whole-game parity vs TS"
"$ASC" doudizhu.ts -o doudizhu.wasm --runtime incremental --optimize --initialMemory 16 >/dev/null
node doudizhu-round-parity.mjs doudizhu.wasm
node doudizhu-round2-parity.mjs doudizhu.wasm
echo "[P1] Texas Hold'em evalHand as .wasm — 4000-hand fuzz parity"
"$ASC" poker-eval.ts -o poker-eval.wasm --runtime stub --optimize --initialMemory 16 >/dev/null
node poker-eval-parity.mjs poker-eval.wasm
echo "[P1] Texas Hold'em FULL ROUND as .wasm — whole-game parity vs TS"
"$ASC" holdem.ts -o holdem.wasm --runtime incremental --optimize --initialMemory 16 >/dev/null
node holdem-round-parity.mjs holdem.wasm
echo "[P1] 狼人杀 Werewolf FULL ROUND as .wasm — whole-game parity vs TS"
"$ASC" werewolf.ts -o werewolf.wasm --runtime incremental --optimize --initialMemory 16 >/dev/null
node werewolf-round-parity.mjs werewolf.wasm
echo "[P1] 自走棋 Auto-battler FULL ROUND as .wasm — whole-game parity vs TS"
"$ASC" autochess.ts -o autochess.wasm --runtime incremental --optimize --initialMemory 16 >/dev/null
node autochess-round-parity.mjs autochess.wasm
echo "[P1] 炉石传说 Hearthstone-like FULL ROUND as .wasm — whole-game parity vs TS"
"$ASC" hearthstone.ts -o hearthstone.wasm --runtime incremental --optimize --initialMemory 16 >/dev/null
node hearthstone-round-parity.mjs hearthstone.wasm
echo "[P1] 三国杀 Sanguosha FULL ROUND as .wasm — whole-game parity vs TS"
# sanguosha is long-running with many response windows => build with the INCREMENTAL runtime (real GC),
# not the stub runtime (no GC) used by the short single-round ports.
"$ASC" sanguosha.ts -o sanguosha.wasm --runtime incremental --optimize --initialMemory 64 >/dev/null
node sanguosha-round-parity.mjs sanguosha.wasm

echo "[P1] 五子棋 Gomoku as .wasm — whole-game parity vs TS"
"$ASC" gomoku.ts -o gomoku.wasm --runtime incremental --optimize --initialMemory 16 >/dev/null
node gomoku-parity.mjs gomoku.wasm

echo "[P1] 黑白棋 Reversi as .wasm — whole-game parity vs TS"
"$ASC" reversi.ts -o reversi.wasm --runtime incremental --optimize --initialMemory 16 >/dev/null
node reversi-parity.mjs reversi.wasm

echo "[P1] 四子棋 Connect Four as .wasm — whole-game parity vs TS"
"$ASC" connect4.ts -o connect4.wasm --runtime incremental --optimize --initialMemory 16 >/dev/null
node connect4-parity.mjs connect4.wasm

echo "[P1] 国际象棋 Chess as .wasm — whole-game parity vs TS"
"$ASC" chess.ts -o chess.wasm --runtime incremental --optimize --initialMemory 32 >/dev/null
node chess-parity.mjs chess.wasm

echo "[P1] 中国象棋 Xiangqi as .wasm — whole-game parity vs TS"
"$ASC" xiangqi.ts -o xiangqi.wasm --runtime incremental --optimize --initialMemory 32 >/dev/null
node xiangqi-parity.mjs xiangqi.wasm

echo "[P1] assemble downloadable packs (wasm-packs/) from every ported game"
rm -rf wasm-packs && mkdir -p wasm-packs
mkpack() { cp "$1" "wasm-packs/$2.wasm"; printf '{"id":"%s","title":"%s","minSeats":%s,"maxSeats":%s}' "$2" "$3" "$4" "$5" > "wasm-packs/$2.meta.json"; }
mkpack blackjack.wasm blackjack "Blackjack" 1 4
mkpack uno.wasm uno "UNO" 2 6
mkpack gofish.wasm gofish "Go Fish" 2 4
mkpack loveletter.wasm loveletter "Love Letter" 2 2
mkpack doudizhu.wasm doudizhu "斗地主" 3 3
mkpack holdem.wasm holdem "Texas Hold'em" 2 6
mkpack werewolf.wasm werewolf "狼人杀" 6 6
mkpack autochess.wasm autochess "自走棋" 2 4
mkpack hearthstone.wasm hearthstone "炉石传说" 2 2
cp sanguosha.wasm wasm-packs/sanguosha.wasm; printf '{"id":"sanguosha","title":"三国杀","minSeats":4,"maxSeats":4}' > wasm-packs/sanguosha.meta.json
mkpack gomoku.wasm gomoku "五子棋" 2 2
mkpack reversi.wasm reversi "黑白棋" 2 2
mkpack connect4.wasm connect4 "四子棋" 2 2
mkpack chess.wasm chess "国际象棋" 2 2
mkpack xiangqi.wasm xiangqi "中国象棋" 2 2
ls wasm-packs/*.wasm | wc -l | xargs echo "packs:"
echo "P1-PACKS PASS ($(ls wasm-packs/*.wasm | wc -l)/15 games packaged)"
