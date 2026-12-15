// easy-engine · Card Battle prototype — a playable Hearthstone-like duel.
// Pure JS + PixiJS (same renderer the engine vendors). Demonstrates the UI-heavy frontend
// primitives a card game needs: cards, text, click targeting, animations, turn logic, AI.
import * as PIXI from 'pixi.js';

const W = 960, H = 720;
let app;

// ---------- data model ----------
let uid = 1;
const CARD_LIB = {
  // cost, type, atk/hp or spell effect
  wolf:   { name: 'Wolf',   cost: 1, type: 'minion', atk: 2, hp: 2, art: 'slime',  color: 0x8fbf6f },
  guard:  { name: 'Guard',  cost: 2, type: 'minion', atk: 2, hp: 5, art: 'crate',  color: 0xbfa06f },
  golem:  { name: 'Golem',  cost: 4, type: 'minion', atk: 5, hp: 6, art: 'gem',    color: 0x6f8fbf },
  dragon: { name: 'Dragon', cost: 7, type: 'minion', atk: 8, hp: 8, art: 'spike',  color: 0xbf6f6f },
  bolt:   { name: 'Bolt',   cost: 1, type: 'spell', dmg: 2, art: 'sparkle', color: 0xbfa06f },
  fire:   { name: 'Fireball', cost: 4, type: 'spell', dmg: 6, art: 'sparkle', color: 0xbf6f4f },
  heal:   { name: 'Heal',   cost: 2, type: 'spell', heal: 4, art: 'coin', color: 0x6fbf8f },
};
const DECK_LIST = ['wolf','wolf','guard','guard','golem','golem','dragon','bolt','bolt','fire','heal','heal'];

function freshDeck() { return DECK_LIST.map(id => ({ uid: uid++, key: id, ...CARD_LIB[id] })); }
function shuffle(a) { for (let i = a.length-1; i>0; i--){ const j=(Math.random()*(i+1))|0; [a[i],a[j]]=[a[j],a[i]]; } return a; }

let player, enemy, turn, busy, selected, winner;

function newGame() {
  player = { hp: 30, mana: 0, maxMana: 0, deck: shuffle(freshDeck()), hand: [], board: [], hero: { uid: uid++ } };
  enemy  = { hp: 30, mana: 0, maxMana: 0, deck: shuffle(freshDeck()), hand: [], board: [], hero: { uid: uid++ } };
  for (let i=0;i<4;i++){ player.hand.push(player.deck.pop()); enemy.hand.push(enemy.deck.pop()); }
  turn = 'player'; busy = false; selected = null; winner = null;
  player.maxMana = 1; player.mana = 1;
  log('Your turn. Mana 1.');
  redraw();
}

// ---------- pixi scaffolding ----------
const layer = { board: null, hand: null, hud: null, fx: null, drag: null };
function mkLayer(z){ const c = new PIXI.Container(); c.zIndex = z; app.stage.addChild(c); return c; }

function roundRect(g, x, y, w, h, r, fill, alpha=1, stroke=null) {
  g.roundRect(x, y, w, h, r).fill({ color: fill, alpha });
  if (stroke != null) g.roundRect(x, y, w, h, r).stroke({ color: stroke, width: 2 });
}

function text(str, size, color, opts={}) {
  const t = new PIXI.Text(str, { fontFamily: 'DejaVu Sans, sans-serif', fontSize: size,
    fill: color, fontWeight: opts.bold ? '700' : '400', align: opts.align || 'left' });
  if (opts.anchor) t.anchor.set(opts.anchor, opts.anchor);
  return t;
}

// ---------- rendering ----------
function redraw() {
  layer.board.removeChildren();
  layer.hand.removeChildren();
  layer.hud.removeChildren();
  drawHud();
  drawBoardSide(enemy, 'enemy');
  drawBoardSide(player, 'player');
  drawHand();
}

function drawHud() {
  // enemy hero avatar (top-centre) — redrawn every frame so the click zone never disappears.
  // HP is shown in the centre; it highlights when you have something that can hit it.
  const targetable = turn==='player' && !busy && !winner && selected &&
    (selected.kind==='attacker' || selected.kind==='spellTarget');
  const heroX = W/2, heroY = 62, heroR = 40;
  const heroG = new PIXI.Graphics();
  heroG.circle(heroX, heroY, heroR).fill({ color: 0x5a2222, alpha: 1 });
  heroG.circle(heroX, heroY, heroR).stroke({ color: targetable?0xff5555:0x804040, width: targetable?4:2 });
  heroG.eventMode = 'static'; heroG.cursor = targetable?'pointer':'default';
  heroG.on('pointertap', () => onHeroTap('enemy'));
  layer.hud.addChild(heroG);
  const ehHp = text(String(enemy.hp), 28, 0xffffff, { anchor:0.5, bold:true });
  ehHp.position.set(heroX, heroY); ehHp.eventMode = 'none'; layer.hud.addChild(ehHp);
  const ehLbl = text('Enemy Hero', 13, 0xffb0b0, { anchor:0.5 });
  ehLbl.position.set(heroX, heroY + heroR + 12); ehLbl.eventMode = 'none'; layer.hud.addChild(ehLbl);
  const eMana = text(`🔷 ${enemy.mana}/${enemy.maxMana}`, 18, 0x8ab4ff);
  eMana.anchor.set(0, 0.5); eMana.position.set(heroX + heroR + 14, heroY); eMana.eventMode='none';
  layer.hud.addChild(eMana);

  // player hero avatar (mirror of the enemy hero) — bottom-left, HP in the centre
  const phX = 74, phY = H-96, phR = 38;
  const phG = new PIXI.Graphics();
  phG.circle(phX, phY, phR).fill({ color: 0x1d4a2a, alpha: 1 });
  phG.circle(phX, phY, phR).stroke({ color: 0x3f8f5a, width: 2 });
  phG.eventMode = 'none';
  layer.hud.addChild(phG);
  const phHp = text(String(player.hp), 28, 0xffffff, { anchor:0.5, bold:true });
  phHp.position.set(phX, phY); phHp.eventMode = 'none'; layer.hud.addChild(phHp);
  const phLbl = text('You', 13, 0xa8ffbf, { anchor:0.5 });
  phLbl.position.set(phX, phY + phR + 12); phLbl.eventMode = 'none'; layer.hud.addChild(phLbl);
  const pMana = text(`🔷 ${player.mana}/${player.maxMana}`, 18, 0x8ab4ff);
  pMana.anchor.set(0, 0.5); pMana.position.set(phX + phR + 14, phY); layer.hud.addChild(pMana);

  // end turn button
  const btn = new PIXI.Graphics();
  const isPlayer = turn==='player' && !busy && !winner;
  roundRect(btn, W-190, H-70, 170, 50, 10, isPlayer?0x1f6feb:0x25303d, 1, isPlayer?0x5fa0ff:0x3a4552);
  btn.eventMode='static'; btn.cursor = isPlayer?'pointer':'default';
  if (isPlayer) btn.on('pointertap', endTurn);
  layer.hud.addChild(btn);
  const bl = text(isPlayer?'End Turn':(turn==='enemy'?'Enemy…':'…'), 18, 0xffffff, {anchor:0.5});
  bl.position.set(W-190+85, H-70+25); layer.hud.addChild(bl);
}

function cardGraphics(card, cw, ch, faceUp) {
  const g = new PIXI.Graphics();
  const col = faceUp ? (card.color||0x3a6ea5) : 0x2a3340;
  roundRect(g, -cw/2, -ch/2, cw, ch, 10, col, 1, faceUp?0x000000:0x1a2230);
  // art circle
  const art = new PIXI.Graphics();
  art.circle(0, -ch/2+ch*0.34, cw*0.26).fill({color: faceUp?0xffffff:0x39424f, alpha:0.22});
  g.addChild(art);
  return g;
}

// blue mana-cost gem in the top-left corner of a card
function addCostBadge(cont, card, cw, ch, small) {
  if (card.cost == null) return;
  const r = small ? 10 : 13;
  const gem = new PIXI.Graphics(); gem.circle(-cw/2+14, -ch/2+14, r).fill({ color: 0x2f6fd0 });
  gem.circle(-cw/2+14, -ch/2+14, r).stroke({ color: 0x9cc4ff, width: small?1:1.5 });
  cont.addChild(gem);
  const cost = text(String(card.cost), small?12:16, 0xffffff, { anchor:0.5, bold:true });
  cost.position.set(-cw/2+14, -ch/2+14); cont.addChild(cost);
}

function minionCard(card, {small=false}={}) {
  const cw = small?70:96, ch = small?92:128;
  const cont = new PIXI.Container();
  const g = cardGraphics(card, cw, ch, true);
  cont.addChild(g);
  // name
  const nm = text(card.name, small?11:13, 0xffffff, {anchor:0.5, bold:true});
  nm.position.set(0, -ch/2 + 14); cont.addChild(nm);
  // atk (bottom-left) / hp (bottom-right)
  const atk = text(String(card.atk), small?16:22, 0xffe08a, {anchor:0.5, bold:true});
  atk.position.set(-cw/2+16, ch/2-16); cont.addChild(atk);
  const hp = text(String(card.hp), small?16:22, 0xff9a9a, {anchor:0.5, bold:true});
  hp.position.set(cw/2-16, ch/2-16); cont.addChild(hp);
  cont.__atkLabel = atk; cont.__hpLabel = hp;
  // cost gem: only on the in-hand card (board minions don't show cost in Hearthstone style)
  if (!small) addCostBadge(cont, card, cw, ch, small);
  return cont;
}

function spellCard(card, {small=false}={}) {
  const cw = small?70:96, ch = small?92:128;
  const cont = new PIXI.Container();
  cont.addChild(cardGraphics(card, cw, ch, true));
  const nm = text(card.name, small?11:13, 0xffffff, {anchor:0.5, bold:true});
  nm.position.set(0, -ch/2+14); cont.addChild(nm);
  const eff = card.dmg ? `⚡${card.dmg}` : `✚${card.heal||0}`;
  const e = text(eff, small?16:22, card.dmg?0xffd27a:0x9affc0, {anchor:0.5, bold:true});
  e.position.set(0, ch/2-20); cont.addChild(e);
  // cost crystal (top-left)
  addCostBadge(cont, card, cw, ch, small);
  return cont;
}

function makeCard(card, opts) { return card.type==='spell' ? spellCard(card, opts) : minionCard(card, opts); }

function drawBoardSide(side, who) {
  const isPlayer = who==='player';
  const y = isPlayer ? H-250 : 250;
  const n = side.board.length;
  const spacing = 110, total = (n-1)*spacing;
  const startX = W/2 - total/2;
  side.board.forEach((m, i) => {
    const c = minionCard(m, {small:true});
    c.position.set(startX + i*spacing, y);
    c.eventMode = 'static';
    const canAttack = isPlayer && turn==='player' && !m.exhausted && !busy && !winner;
    c.cursor = canAttack ? 'grab' : 'pointer';
    c.on('pointerdown', (e) => {
      if (isPlayer) startAttackDrag('player', m, c.x, c.y, e.global.x, e.global.y);
      else startAttackDrag('enemy', m, c.x, c.y, e.global.x, e.global.y);
    });
    // attack-ready glow
    if (isPlayer && turn==='player' && !m.exhausted && !busy) {
      const ring = new PIXI.Graphics(); ring.roundRect(-36,-48,72,96,10).stroke({color:0x7ee787,width:2});
      c.addChild(ring);
    }
    // selected target highlight
    if (selected && selected.kind==='attackerTarget' && !isPlayer) {
      const r2 = new PIXI.Graphics(); r2.roundRect(-36,-48,72,96,10).stroke({color:0xff5555,width:3}); c.addChild(r2);
    }
    layer.board.addChild(c);
  });
}

function drawHand() {
  const n = player.hand.length;
  const cw = 96, gap = 8, total = n*cw + (n-1)*gap;
  const startX = W/2 - total/2 + cw/2;
  player.hand.forEach((card, i) => {
    const c = makeCard(card);
    const affordable = card.cost <= player.mana;
    c.position.set(startX + i*(cw+gap), H-130);
    c.eventMode = 'static'; c.cursor = affordable?'pointer':'default';
    if (selected && selected.kind==='hand' && selected.card===card) {
      c.y -= 24; const r = new PIXI.Graphics(); r.roundRect(-52,-70,104,140,10).stroke({color:0xffd700,width:3}); c.addChild(r);
    }
    if (!affordable || turn!=='player' || busy) c.alpha = 0.5;
    c.eventMode = 'static'; c.cursor = affordable ? 'grab' : 'default';
    c.on('pointerdown', (e) => startPlayDrag(card, c.x, c.y, e.global.x, e.global.y));
    layer.hand.addChild(c);
  });

  // enemy hand (face down) — below the hero portrait
  const en = enemy.hand.length;
  for (let i=0;i<en;i++){
    const c = new PIXI.Container(); c.addChild(cardGraphics({}, 60, 84, false));
    c.position.set(W/2 - (en-1)*30 + i*60, 150); layer.hand.addChild(c);
  }
}

// ---------- drag interaction (Hearthstone-style) ----------
// Drag a hand card to play it (minion: drop on the table; spell: drop on a target), or drag one of
// your ready minions onto an enemy minion / the enemy hero to attack. While dragging, a dashed
// curved arrow follows the pointer. A quick tap (no movement) still works as a click fallback.
let drag = null;
const TAP_SLOP = 8;

function heroPos() { return { x: W/2, y: 62, r: 38 }; }

function boardLayout(n) {
  const spacing = 110, total = (n-1)*spacing;
  return { startX: W/2 - total/2, spacing };
}

// Return the enemy target under a point: {type:'minion', minion} | {type:'hero'} | null.
function enemyTargetAt(x, y) {
  const hp = heroPos();
  if (Math.hypot(x-hp.x, y-hp.y) <= hp.r + 14) return { type:'hero' };
  const { startX, spacing } = boardLayout(enemy.board.length);
  for (let i=0;i<enemy.board.length;i++){
    const cx = startX + i*spacing, cy = 250;
    if (Math.abs(x-cx) <= 36 && Math.abs(y-cy) <= 48) return { type:'minion', minion: enemy.board[i] };
  }
  return null;
}

function pathPoints(x0,y0,x1,y1) {
  const mx = (x0+x1)/2, my = Math.min(y0,y1) - Math.max(60, Math.abs(x1-x0)*0.22);
  const pts = [];
  const N = 48;
  for (let i=0;i<=N;i++){ const t=i/N, it=1-t;
    pts.push([it*it*x0 + 2*it*t*mx + t*t*x1, it*it*y0 + 2*it*t*my + t*t*y1]); }
  return pts;
}

// Draw a dashed curved arrow with an arrowhead from (x0,y0) to (x1,y1).
function drawArrow(g, x0,y0, x1,y1, color) {
  g.clear();
  const pts = pathPoints(x0,y0,x1,y1);
  const dash = 10, gap = 7;
  let acc = 0, on = true;
  g.setStrokeStyle({ width: 5, color, cap:'round' });
  for (let i=1;i<pts.length;i++){
    const [ax,ay] = pts[i-1], [bx,by] = pts[i];
    const seg = Math.hypot(bx-ax, by-ay);
    if (on) { g.moveTo(ax,ay); g.lineTo(bx,by); }
    acc += seg;
    if (acc >= (on?dash:gap)) { on = !on; acc = 0; }
  }
  g.stroke();
  // arrowhead
  const [ex,ey] = pts[pts.length-1];
  const [px,py] = pts[pts.length-4] || pts[pts.length-2];
  const ang = Math.atan2(ey-py, ex-px);
  const hl = 20, hw = 0.5;
  g.setStrokeStyle({ width: 5, color, cap:'round' });
  g.moveTo(ex,ey); g.lineTo(ex - hl*Math.cos(ang-hw), ey - hl*Math.sin(ang-hw));
  g.moveTo(ex,ey); g.lineTo(ex - hl*Math.cos(ang+hw), ey - hl*Math.sin(ang+hw));
  g.stroke();
}

function startPlayDrag(card, originX, originY, gx, gy) {
  if (turn!=='player' || busy || winner) return;
  if (card.cost > player.mana) { flash('Not enough mana'); return; }
  // a ghost of the card follows the pointer; arrows only matter for targeted spells
  const ghost = makeCard(card, { small:false });
  ghost.alpha = 0.92; ghost.eventMode = 'none';
  ghost.position.set(gx, gy);
  layer.drag.addChild(ghost);
  const arrow = new PIXI.Graphics(); arrow.eventMode = 'none';
  layer.drag.addChild(arrow);
  drag = { kind:'play', card, originX, originY, ghost, arrow, startGX:gx, startGY:gy, moved:false, lastGX:gx, lastGY:gy };
  layer.hand.alpha = 0.4; // dim the resting hand while a card is out
  onDragMove(gx, gy);
}

function startAttackDrag(who, minion, originX, originY, gx, gy) {
  if (turn!=='player' || busy || winner) return;
  if (who!=='player') {
    // clicking an enemy while something is selected resolves it (click fallback)
    const t = enemyTargetAt(gx, gy);
    if (t && selected) { resolveSelectedOn(t); }
    return;
  }
  if (minion.exhausted) { flash('Already attacked'); return; }
  const arrow = new PIXI.Graphics(); arrow.eventMode = 'none';
  layer.drag.addChild(arrow);
  drag = { kind:'attack', minion, originX, originY, arrow, startGX:gx, startGY:gy, moved:false, lastGX:gx, lastGY:gy };
  onDragMove(gx, gy);
}

function onDragMove(gx, gy) {
  if (!drag) return;
  drag.lastGX = gx; drag.lastGY = gy;
  if (Math.hypot(gx-drag.startGX, gy-drag.startGY) > TAP_SLOP) drag.moved = true;
  if (drag.kind==='play') {
    drag.ghost.position.set(gx, gy);
    if (drag.card.type==='spell' && drag.card.dmg) {
      const t = enemyTargetAt(gx, gy);
      const col = t ? 0xff4d4d : 0x9ad0ff;
      drawArrow(drag.arrow, drag.originX, drag.originY, gx, gy, col);
    } else if (drag.card.type === 'minion') {
      // green arrow toward where the minion will land
      drawArrow(drag.arrow, drag.originX, drag.originY, gx, gy, 0x8effa0);
    } else {
      drag.arrow.clear();
    }
  } else if (drag.kind==='attack') {
    const t = enemyTargetAt(gx, gy);
    const col = t ? 0xff4d4d : 0x9affa0;
    drawArrow(drag.arrow, drag.originX, drag.originY, gx, gy, col);
  }
}

function onDragEnd(gx, gy) {
  if (!drag) return;
  const d = drag; drag = null;
  if (d.ghost) d.ghost.destroy();
  if (d.arrow) d.arrow.destroy();
  layer.hand.alpha = 1;

  if (d.kind==='play') {
    const card = d.card;
    if (card.type==='spell' && card.heal) { castHeal(card); return; }        // heal: self, no target
    if (card.type==='spell') {                                             // damage spell: needs a target
      const t = enemyTargetAt(gx, gy);
      if (!t) { flash('Drop on a target'); redraw(); return; }
      if (t.type==='hero') { castSpellHero(card); } else { castSpell(card, t.minion); }
      return;
    }
    // minion: tap drops instantly; drag requires dropping onto the table (above the hand)
    if (!d.moved || gy < H - 150) { playMinion(card); }
    else { flash('Drop on the table'); redraw(); }
    return;
  }

  if (d.kind==='attack') {
    const t = enemyTargetAt(gx, gy);
    if (!d.moved) { // no drag: select for the click fallback
      selected = { kind:'attacker', minion: d.minion };
      flash('Now click an enemy (or drag)'); redraw(); return;
    }
    if (!t) { flash('Drop on an enemy'); redraw(); return; }
    if (t.type==='hero') { attackHeroWith(d.minion); } else { attack(d.minion, t.minion); }
    return;
  }
}

// click fallback: resolve a selected attacker/spell on the tapped enemy target
function resolveSelectedOn(t) {
  if (selected.kind==='attacker') {
    if (t.type==='hero') attackHeroWith(selected.minion); else attack(selected.minion, t.minion);
  } else if (selected.kind==='spellTarget') {
    if (t.type==='hero') castSpellHero(selected.card); else castSpell(selected.card, t.minion);
  }
}

// ---------- interaction ----------
function onHandTap(card) {
  if (turn!=='player' || busy || winner) return;
  if (card.cost > player.mana) { flash('Not enough mana'); return; }
  if (card.type === 'spell') {
    // spells: bolt/fire target enemy, heal targets self
    if (card.heal) { castHeal(card); }
    else { selected = { kind:'spellTarget', card }; flash('Pick a target'); redraw(); }
  } else {
    // minion: play immediately onto board (if space)
    playMinion(card);
  }
}

function playMinion(card) {
  if (player.board.length >= 7) { flash('Board full'); return; }
  const idx = player.hand.indexOf(card); if (idx<0) return;
  player.hand.splice(idx,1);
  player.mana -= card.cost;
  const m = { uid: card.uid, name: card.name, atk: card.atk, hp: card.hp, color: card.color, exhausted: true, justPlayed: true };
  player.board.push(m);
  log(`You play ${card.name}`);
  redraw();
  setTimeout(()=>{ m.justPlayed = false; }, 50);
}

function onMinionTap(who, m) {
  if (turn!=='player' || busy || winner) return;
  if (who==='player') {
    // select an attacker (must not be exhausted and be able to attack this turn)
    if (m.exhausted) { flash('Already attacked'); return; }
    selected = { kind:'attacker', minion: m };
    flash('Pick an enemy to attack (or hero)'); redraw();
  } else if (who==='enemy') {
    if (selected && selected.kind==='attacker') { attack(selected.minion, m); }
    else if (selected && selected.kind==='spellTarget') { castSpell(selected.card, m); }
  }
}

function attack(attacker, defender) {
  attacker.exhausted = true;
  const a = attacker.atk, d = defender.atk;
  defender.hp -= a; attacker.hp -= d;
  floatText(defender, `-${a}`, 0xff6b6b);
  floatText(attacker, `-${d}`, 0xffa06b);
  log(`${attacker.name} attacks ${defender.name} (${a} vs ${d})`);
  // resolve deaths
  if (defender.hp <= 0) { enemy.board = enemy.board.filter(x=>x!==defender); log(`${defender.name} dies`); }
  if (attacker.hp <= 0) { player.board = player.board.filter(x=>x!==attacker); log(`${attacker.name} dies`); }
  selected = null;
  redraw();
  checkWinner();
}

function castSpell(card, target) {
  const idx = player.hand.indexOf(card); if (idx<0) return;
  player.hand.splice(idx,1); player.mana -= card.cost;
  target.hp -= card.dmg||0;
  floatText(target, `-${card.dmg}`, 0xffd27a);
  log(`You cast ${card.name} on ${target.name} (-${card.dmg})`);
  if (target.hp <= 0) { enemy.board = enemy.board.filter(x=>x!==target); log(`${target.name} dies`); }
  selected = null; redraw(); checkWinner();
}

function castHeal(card) {
  const idx = player.hand.indexOf(card); if (idx<0) return;
  player.hand.splice(idx,1); player.mana -= card.cost;
  player.hp = Math.min(30, player.hp + (card.heal||0));
  floatTextAt(W/2, H-300, `+${card.heal}`, 0x7ee787);
  log(`You cast ${card.name} (+${card.heal})`);
  redraw();
}

function castSpellHero(card) {
  const idx = player.hand.indexOf(card); if (idx<0) { selected=null; redraw(); return; }
  player.hand.splice(idx,1); player.mana -= card.cost;
  enemy.hp -= (card.dmg||0);
  floatTextAt(W/2, 62, `-${card.dmg}`, 0xffd27a);
  log(`You cast ${card.name} at the enemy hero (-${card.dmg})`);
  selected = null; redraw(); checkWinner();
}

function attackHeroWith(minion) {
  minion.exhausted = true;
  enemy.hp -= minion.atk;
  floatTextAt(W/2, 62, `-${minion.atk}`, 0xff6b6b);
  log(`${minion.name} hits the enemy hero for ${minion.atk}`);
  selected = null; redraw(); checkWinner();
}

function onHeroTap(who) {
  if (turn!=='player' || busy || winner || !selected) return;
  // spell aimed at the enemy hero (e.g. Fireball / Bolt face)
  if (selected.kind==='spellTarget') { castSpellHero(selected.card); return; }
  // minion attacking face
  if (selected.kind!=='attacker') return;
  attackHeroWith(selected.minion);
}

// ---------- turn flow ----------
function endTurn() {
  if (turn!=='player' || busy || winner) return;
  selected = null;
  turn = 'enemy'; busy = true;
  redraw();
  player.board.forEach(m => m.exhausted = false); // refresh at start of next player turn
  setTimeout(enemyTurn, 700);
}

function enemyTurn() {
  enemy.maxMana = Math.min(10, enemy.maxMana + 1);
  enemy.mana = enemy.maxMana;
  if (enemy.hand.length < 6 && enemy.deck.length) enemy.hand.push(enemy.deck.pop());
  redraw();
  log('Enemy turn…');
  let acted = 0;
  const step = () => {
    if (winner) return;
    // 1) play affordable minions
    let played = false;
    for (const card of [...enemy.hand]) {
      if (card.type==='minion' && card.cost <= enemy.mana && enemy.board.length < 7) {
        enemy.hand.splice(enemy.hand.indexOf(card),1);
        enemy.mana -= card.cost;
        enemy.board.push({ uid:card.uid, name:card.name, atk:card.atk, hp:card.hp, color:card.color, exhausted:true });
        log(`Enemy plays ${card.name}`);
        played = true; break;
      }
    }
    if (played) { redraw(); return setTimeout(step, 500); }
    // 2) attack with ready minions
    const ready = enemy.board.find(m => !m.exhausted);
    if (ready) {
      ready.exhausted = true;
      if (player.board.length) {
        const t = player.board[0];
        t.hp -= ready.atk; ready.hp -= t.atk;
        floatText(t, `-${ready.atk}`, 0xff6b6b);
        log(`Enemy ${ready.name} attacks ${t.name}`);
        if (t.hp<=0) player.board = player.board.filter(x=>x!==t);
        if (ready.hp<=0) enemy.board = enemy.board.filter(x=>x!==ready);
      } else {
        player.hp -= ready.atk;
        floatTextAt(W/2, H-300, `-${ready.atk}`, 0xff6b6b);
        log(`Enemy ${ready.name} hits you for ${ready.atk}`);
      }
      redraw(); checkWinner();
      if (winner) return;
      return setTimeout(step, 500);
    }
    // enemy done -> back to player
    finishEnemyTurn();
  };
  setTimeout(step, 400);
}

function finishEnemyTurn() {
  enemy.board.forEach(m => m.exhausted = false);
  player.maxMana = Math.min(10, player.maxMana + 1);
  player.mana = player.maxMana;
  if (player.hand.length < 6 && player.deck.length) player.hand.push(player.deck.pop());
  turn='player'; busy=false;
  log(`Your turn. Mana ${player.mana}.`);
  redraw();
}

function checkWinner() {
  if (winner) return;
  if (enemy.hp <= 0) { winner='player'; }
  else if (player.hp <= 0) { winner='enemy'; }
  if (winner) { redraw(); showBanner(); }
}

// ---------- fx ----------
function floatText(minion, str, color) {
  // find the minion's display to float from (approx: use board center)
  floatTextAt(W/2, 250, str, color);
}
function floatTextAt(x, y, str, color) {
  const t = text(str, 30, color, {anchor:0.5, bold:true});
  t.position.set(x, y); layer.fx.addChild(t);
  let life = 0;
  const tick = (dt) => { life += dt; t.y -= 1.5*dt; t.alpha = Math.max(0, 1 - life/0.9); };
  const fn = (tk) => { tick(tk.deltaMS/16.6); if (life < 0.9) requestAnimationFrame(()=>fn(tk)); else t.destroy(); };
  requestAnimationFrame(()=>fn({deltaMS:16.6}));
}
function flash(msg) {
  const t = text(msg, 20, 0xffd27a, {anchor:0.5, bold:true});
  t.position.set(W/2, H/2); layer.fx.addChild(t);
  setTimeout(()=>t.destroy(), 900);
}
function log(msg) {
  window.__log = window.__log || [];
  window.__log.push(msg);
  console.log('[game]', msg);
}

function showBanner() {
  const bg = new PIXI.Graphics(); bg.rect(0,0,W,H).fill({color:0x000000, alpha:0.7}); layer.fx.addChild(bg);
  const win = winner==='player';
  const t = text(win ? 'You Win!' : 'You Lose', 56, win?0x7ee787:0xff7b72, {anchor:0.5, bold:true});
  t.position.set(W/2, H/2-30); layer.fx.addChild(t);
  const btn = new PIXI.Graphics(); roundRect(btn, W/2-90, H/2+40, 180, 52, 10, 0x1f6feb, 1, 0x5fa0ff);
  btn.eventMode='static'; btn.cursor='pointer'; btn.on('pointertap', ()=>{ layer.fx.removeChildren(); newGame(); });
  layer.fx.addChild(btn);
  const bl = text('Play again', 20, 0xffffff, {anchor:0.5}); bl.position.set(W/2, H/2+66); layer.fx.addChild(bl);
}

// ---------- boot ----------
async function run() {
  app = new PIXI.Application();
  await app.init({ width: W, height: H, background: '#0b0e11', antialias: true });
  document.getElementById('stage').appendChild(app.canvas);
  app.stage.sortableChildren = true;
  layer.board = mkLayer(10);
  layer.hand  = mkLayer(20);
  layer.hud   = mkLayer(30);
  layer.fx    = mkLayer(40);
  layer.drag  = mkLayer(50);

  // global drag tracking: the drag ghost + dashed arrow follow the pointer; releasing resolves it.
  app.stage.eventMode = 'static';
  app.stage.hitArea = app.screen;
  app.stage.on('pointermove', (e) => onDragMove(e.global.x, e.global.y));
  app.stage.on('pointerup', (e) => onDragEnd(e.global.x, e.global.y));
  app.stage.on('pointerupoutside', (e) => onDragEnd(e.global.x, e.global.y));

  newGame();
  window.__cardgame = {
    get state(){ return { turn, winner, php: player.hp, ehp: enemy.hp,
      pmana: player.mana, hand: player.hand.map(c=>c.name), pboard: player.board.length, eboard: enemy.board.length }; },
    endTurn, playFirst: ()=>onHandTap(player.hand[0]),
    // test helpers
    playFirstAffordable: ()=>{ const c=player.hand.find(x=>x.cost<=player.mana); if(c) onHandTap(c); return !!c; },
    selectFirstReadyMinion: ()=>{ const m=player.board.find(x=>!x.exhausted); if(m){ selected={kind:'attacker',minion:m}; } return !!m; },
    tapEnemyHero: ()=>onHeroTap('enemy'),
    // drag simulation helpers (exercise the real drag code paths)
    dragPlay(card, toX, toY){ if(!card) return false; startPlayDrag(card, W/2, H-130, W/2, H-130); onDragMove(toX,toY); onDragEnd(toX,toY); return true; },
    dragAttackSelf(toX,toY){ const m=player.board.find(x=>!x.exhausted); if(!m) return false; startAttackDrag('player', m, W/2, H-250, W/2, H-250); onDragMove(toX,toY); onDragEnd(toX,toY); return true; },
    // drag a specific hand card of a type (minion/spell) through the real drag path
    dragPlayType(type, toX, toY){ const c=player.hand.find(x=>x.type===type && x.cost<=player.mana); if(!c) return false; startPlayDrag(c, W/2, H-130, W/2, H-130); onDragMove(toX,toY); onDragEnd(toX,toY); return true; },
    get dragging(){ return !!drag; },
    layer,
  };
}
run();
