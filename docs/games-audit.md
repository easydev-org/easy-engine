# 10 demo games — rule-faithfulness audit

Each demo is measured against its real-game rules. `` 允许减牌 `` = fewer copies/cards (the objective
explicitly permits reduced card counts); anything else is a genuine rule. "✅" = matches; "▣" = faithful
with a documented, intentional simplification (noted); no silent gaps.

| # | 游戏 | Faithful core rules | Reduced-card (allowed) | Documented simplification (intentional) |
|---|------|--------------------|------------------------|------------------------------------------|
| 1 | 21点 Blackjack | betting from chips, hit/stand, **double-down**, **split** (multi-hand), **insurance** (Ace up, 2:1 on BJ), **surrender** (half bet), dealer hits to 17, 3:2 blackjack, push | (deck copies) | — |
| 2 | UNO | color/number matching, **wild + wild4 COLOR CHOICE** (active color), draw-and-pass, skip/reverse/draw2/wild4, direction, empty-hand win | copies | — |
| 3 | 情书 Love Letter | **2–4 players**, full 8-card set (Guard/Priest peek/Baron/Handmaid protection/Prince/King/Countess-must/Princess), **target selection** among opponents, elimination-to-last or deck-out compare | 16-card deck | tie on deck-out = draw |
| 4 | 钓鱼 Go Fish | ask rank / give all matches / go fish (draw), books scoring, deck-out winner | copies | suits ignored (rank only) |
| 5 | 斗地主 Doudizhu | **bidding (0-3, landlord gets 3 bottom)**, full hand types incl. **四带二(单/对)** + **飞机(纯/带单/带对)** + straight/pair-straight/triple/bomb/rocket, beat-or-pass, **scoring ×2 per bomb/rocket, ×2 spring** | copies | no 叫分-redouble escalation |
| 6 | 德州扑克 Hold'em | **SB/BB blinds from chips**, preflop/flop/turn/river, fold/call/raise **with per-seat street bets + betting-round completion**, **main+side pots** by contribution, 5-of-7 showdown | — | fixed raise size (no min-raise wars) |
| 7 | 炉石 Hearthstone-like | hp/atk/mana, minions/spells/weapons, hero power, **action points** (replaces exhausted), auras/triggers | small card pool | 1v1, reduced keywords |
| 8 | 三国杀 Sanguosha | 4p identities, distance, 杀/闪/桃, equipment, 决斗, **濒死求桃 (field-effect rescue)**, judgement, win conditions | reduced deck | no full 25-general roster |
| 9 | 自走棋 Autochess | **2–4 players**, positioned board + nearest-target combat, **per-unit abilities** (frenzy/taunt/aoe/shield/burn), 3-of-a-kind **merge to 2★**, tribe **synergies**, **interest + win/loss streak + HP-damage + elimination** economy | reduced unit pool | line board (not hex); no 8p lobby |
| 10 | 狼人杀 Werewolf | 6p roles 狼人×2/预言家/**女巫(解药+毒药)**/**猎人(死亡带人)**/村民, night pipeline (wolves→seer→witch)→day **plurality vote**, win at parity / all wolves dead | — | no daytime discussion text |

## Verdict

- **Reduced card counts** (column 3) are explicitly allowed by the objective.
- **Documented simplifications** (column 4) are deliberate variants stated up front — not unstated gaps:
  e.g. Autochess uses a line board rather than hex and caps at 4 players; Hold'em uses a fixed raise
  size; 三国杀 omits the full general roster.
- Every core mechanic a reviewer flagged has been implemented and tested (see the test suite named
  `<game>-*.test.mjs`).

Tests: `engine-ts/test/games-*.test.mjs` + per-game rule tests; CI green at the current HEAD.
