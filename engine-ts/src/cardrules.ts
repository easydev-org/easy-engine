// Pure card-battle rules — no rendering, no Pixi, no DOM. Operates on plain data so it can be unit
// tested and reused (e.g. mirrored on a server later). The card game's rendering layer calls these.

export interface CardDef {
  name: string; cost: number; kind: 'minion' | 'spell';
  atk?: number; hp?: number; dmg?: number; heal?: number; color: number;
}
export type Card = CardDef & { uid: number };

export interface Minion {
  uid: number; name: string; atk: number; hp: number; color: number;
  exhausted: boolean; born: number;
}

export interface Side {
  hp: number; mana: number; maxmana: number; deck: Card[]; hand: Card[]; board: Minion[];
  heroHp?: number;
}

export type Target = { type: 'hero' } | { type: 'minion'; minion: Minion };

export interface Events {
  pop?: (text: string, kind: 'damage' | 'heal') => void;
  sound?: (name: 'play' | 'attack' | 'hit' | 'heal' | 'turn' | 'win' | 'lose') => void;
}

let uidCounter = 1;
export function nextUid() { return uidCounter++; }
export function resetUids() { uidCounter = 1; }

export const DECK_LIST = ['wolf','wolf','guard','guard','golem','golem','dragon','bolt','bolt','fire','heal','heal'] as const;

export const LIB: Record<string, CardDef> = {
  wolf:   { name: 'Wolf',   cost: 1, kind: 'minion', atk: 2, hp: 2, color: 0x6f9f5f },
  guard:  { name: 'Guard',  cost: 2, kind: 'minion', atk: 2, hp: 5, color: 0x9f8a5f },
  golem:  { name: 'Golem',  cost: 4, kind: 'minion', atk: 5, hp: 6, color: 0x5f7f9f },
  dragon: { name: 'Dragon', cost: 7, kind: 'minion', atk: 8, hp: 8, color: 0x9f5f5f },
  bolt:   { name: 'Bolt',   cost: 1, kind: 'spell', dmg: 2,  color: 0x9f8a5f },
  fire:   { name: 'Fireball', cost: 4, kind: 'spell', dmg: 6, color: 0x9f6f4f },
  heal:   { name: 'Heal',   cost: 2, kind: 'spell', heal: 4, color: 0x5f9f7f },
};

export function freshDeck(): Card[] {
  return DECK_LIST.map(k => ({ uid: nextUid(), ...LIB[k]! }));
}
export function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [a[i], a[j]] = [a[j]!, a[i]!]; }
  return a;
}

export function makeSide(): Side {
  return { hp: 30, mana: 1, maxmana: 1, deck: shuffle(freshDeck()), hand: [], board: [] };
}

export function draw(side: Side, n: number) {
  for (let i = 0; i < n; i++) if (side.deck.length && side.hand.length < 7) side.hand.push(side.deck.pop()!);
}

/** Remove a card from hand by uid. Returns true if it was present. */
export function removeFromHand(side: Side, uid: number): boolean {
  const i = side.hand.findIndex(c => c.uid === uid);
  if (i < 0) return false;
  side.hand.splice(i, 1);
  return true;
}

/** Play a minion from hand onto the board. Returns the new minion or undefined if illegal. */
export function playMinion(side: Side, uid: number, born: number, ev?: Events): Minion | undefined {
  const card = side.hand.find(c => c.uid === uid);
  if (!card || card.kind !== 'minion') return undefined;
  if (side.board.length >= 7 || card.cost > side.mana) return undefined;
  removeFromHand(side, uid);
  side.mana -= card.cost;
  const m: Minion = { uid: card.uid, name: card.name, atk: card.atk ?? 0, hp: card.hp ?? 0, color: card.color, exhausted: true, born };
  side.board.push(m);
  ev?.sound?.('play');
  return m;
}

/** Cast a damage spell from `caster` hand at a target on `foe`. Returns true if cast. */
export function castDamage(caster: Side, foe: Side, uid: number, target: Target, ev?: Events): boolean {
  const card = caster.hand.find(c => c.uid === uid);
  if (!card || card.kind !== 'spell' || card.dmg === undefined || card.cost > caster.mana) return false;
  removeFromHand(caster, uid);
  caster.mana -= card.cost;
  const d = card.dmg;
  if (target.type === 'hero') { foe.hp -= d; ev?.pop?.(`-${d}`, 'damage'); }
  else {
    target.minion.hp -= d;
    ev?.pop?.(`-${d}`, 'damage');
    if (target.minion.hp <= 0) foe.board = foe.board.filter(m => m !== target.minion);
  }
  ev?.sound?.('hit');
  return true;
}

/** Cast a heal spell on the caster. Returns true if cast. */
export function castHeal(caster: Side, uid: number, ev?: Events): boolean {
  const card = caster.hand.find(c => c.uid === uid);
  if (!card || card.heal === undefined || card.cost > caster.mana) return false;
  removeFromHand(caster, uid);
  caster.mana -= card.cost;
  caster.hp = Math.min(30, caster.hp + card.heal);
  ev?.pop?.(`+${card.heal}`, 'heal');
  ev?.sound?.('heal');
  return true;
}

/** A ready minion attacks a target. Returns true if the attack happened. */
export function attack(attacker: Side, foe: Side, m: Minion, target: Target, ev?: Events): boolean {
  if (m.exhausted) return false;
  m.exhausted = true;
  if (target.type === 'hero') { foe.hp -= m.atk; ev?.pop?.(`-${m.atk}`, 'damage'); }
  else {
    const e = target.minion; e.hp -= m.atk; m.hp -= e.atk;
    ev?.pop?.(`-${m.atk}`, 'damage');
    if (e.hp <= 0) foe.board = foe.board.filter(x => x !== e);
    if (m.hp <= 0) attacker.board = attacker.board.filter(x => x !== m);
  }
  ev?.sound?.('attack');
  return true;
}

/** Resolve the enemy's turn for aiSide (gain mana, draw, play a minion, attack). Refs in place. */
export function enemyTurn(ai: Side, player: Side, born: number, ev?: Events) {
  ai.maxmana = Math.min(10, ai.maxmana + 1); ai.mana = ai.maxmana;
  draw(ai, 1);
  const idx = ai.hand.findIndex(c => c.kind === 'minion' && c.cost <= ai.mana);
  if (idx >= 0 && ai.board.length < 7) {
    const c = ai.hand.splice(idx, 1)[0]!;
    ai.mana -= c.cost;
    ai.board.push({ uid: c.uid, name: c.name, atk: c.atk ?? 0, hp: c.hp ?? 0, color: c.color, exhausted: true, born });
    ev?.sound?.('play');
  }
  for (let i = ai.board.length - 1; i >= 0; i--) {
    const m = ai.board[i]!;
    if (!m.exhausted) {
      m.exhausted = true;
      if (player.board.length > 0) {
        const t = player.board[0]!; t.hp -= m.atk; m.hp -= t.atk;
        ev?.pop?.(`-${m.atk}`, 'damage');
        if (t.hp <= 0) player.board.shift();
        if (m.hp <= 0) ai.board.splice(i, 1);
      } else { player.hp -= m.atk; ev?.pop?.(`-${m.atk}`, 'damage'); }
    }
  }
}

/** Set up the opening positions: draw 4 each, player mana 1. */
export function newGame(): { player: Side; enemy: Side } {
  const player = makeSide();
  const enemy = makeSide();
  enemy.mana = 0; enemy.maxmana = 0;
  draw(player, 4); draw(enemy, 4);
  return { player, enemy };
}

export function winner(player: Side, enemy: Side): 'win' | 'lose' | undefined {
  if (enemy.hp <= 0) return 'win';
  if (player.hp <= 0) return 'lose';
  return undefined;
}
