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
const layer = { board: null, hand: null, hud: null, fx: null };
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
  // enemy hp (top) / player hp (bottom) + mana
  const eHp = text(`Enemy  ❤ ${enemy.hp}`, 22, 0xff8a8a, { bold:true });
  eHp.position.set(20, 14); layer.hud.addChild(eHp);
  const eMana = text(`🔷 ${enemy.mana}/${enemy.maxMana}`, 18, 0x8ab4ff);
  eMana.position.set(20, 44); layer.hud.addChild(eMana);

  const pHp = text(`You  ❤ ${player.hp}`, 22, 0x8affa0, { bold:true });
  pHp.anchor.set(0,0); pHp.position.set(20, H-64); layer.hud.addChild(pHp);
  const pMana = text(`🔷 ${player.mana}/${player.maxMana}`, 18, 0x8ab4ff);
  pMana.position.set(20, H-36); layer.hud.addChild(pMana);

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
  const cost = text(String(card.cost), small?13:16, 0xffffff, {anchor:0.5, bold:true});
  const gem = new PIXI.Graphics(); gem.circle(-cw/2+14, -ch/2+14, small?10:13).fill({color:0x2f6fd0});
  cont.addChild(gem); cost.position.set(-cw/2+14, -ch/2+14); cont.addChild(cost);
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
    c.eventMode = 'static'; c.cursor = 'pointer';
    c.on('pointertap', () => onMinionTap(who, m));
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
    c.on('pointertap', () => onHandTap(card));
    layer.hand.addChild(c);
  });

  // enemy hand (face down)
  const en = enemy.hand.length;
  for (let i=0;i<en;i++){
    const c = new PIXI.Container(); c.addChild(cardGraphics({}, 60, 84, false));
    c.position.set(W/2 - (en-1)*30 + i*60, 120); layer.hand.addChild(c);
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

function attackHero(who) {
  // clicking the enemy hero: attack face
  if (turn!=='player' || busy || !selected || selected.kind!=='attacker') return;
  const a = selected.minion;
  a.exhausted = true;
  enemy.hp -= a.atk;
  floatTextAt(W/2, 120, `-${a.atk}`, 0xff6b6b);
  log(`${a.name} hits the enemy hero for ${a.atk}`);
  selected = null; redraw(); checkWinner();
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

  // hero click zones (attack face)
  const enemyHero = new PIXI.Graphics(); enemyHero.circle(W/2, 120, 46).fill({color:0x000000, alpha:0.01});
  enemyHero.eventMode='static'; enemyHero.on('pointertap', ()=>attackHero('enemy'));
  layer.hud.addChild(enemyHero);

  newGame();
  window.__cardgame = {
    get state(){ return { turn, winner, php: player.hp, ehp: enemy.hp,
      pmana: player.mana, hand: player.hand.map(c=>c.name), pboard: player.board.length, eboard: enemy.board.length }; },
    endTurn, playFirst: ()=>onHandTap(player.hand[0]),
  };
}
run();
