# Card Battle prototype (Hearthstone-style)

A playable duel demonstrating the UI-heavy frontend a card game needs, using the same PixiJS the
engine vendors. Not the ECS engine — this is a showcase prototype for card-game UX.

## Features
- Hand of cards, mana crystals (grow each turn), minions on board (attack/HP), spells
  (damage / heal), enemy AI, turn flow, win/lose banner + play again, floating damage numbers.
- **Drag interaction (Hearthstone-style):**
  - Drag a **minion** card from your hand onto the table to play it.
  - Drag a **damage spell** (Bolt / Fireball) from your hand onto an enemy minion or the enemy hero
    to cast it. A dashed curved arrow follows the pointer, turning red over a valid target.
  - Drag one of your ready **minions** onto an enemy minion or the enemy hero to attack; a dashed
    arrow shows the strike. (A quick tap still works as a click fallback.)
- While dragging, the resting hand dims and a ghost of the card follows the pointer.

## Play
Open `index.html` (served). Drag a card to the table / an enemy to play or attack; the End Turn
button runs the AI.

## Note
Rules are a local front-end simulation for the demo. In production the server is authoritative (the
engine only renders and sends moves) — see the `?server=` network client in `dist/`.
