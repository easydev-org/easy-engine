# Card Battle prototype (Hearthstone-style)

A playable duel demonstrating the UI-heavy frontend a card game needs, using the same PixiJS the
engine vendors. Not the ECS engine — this is a showcase prototype for card-game UX.

Features: hand of cards, mana crystals (grow each turn), minions on board (attack/HP), spells
(damage / heal), click-to-select attacker then click an enemy minion or the enemy hero to attack,
enemy AI that plays minions and attacks, turn flow, win/lose banner + play again, floating damage
numbers, hand/board layout.

Open index.html (served). Click a card to play (minions go to your board; spells need a target);
click your minion then an enemy to attack; End Turn runs the AI.
