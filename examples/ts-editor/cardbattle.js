// Card Battle — the first game built on engine-ts. All game state, layout, drag interaction and
// animation live here in TypeScript; the engine's Renderer draws entities via PixiJS. No marshal:
// the same objects that hold state are the ones rendered.
import { Game, Ease } from './index.js';
import { sprite, text } from './ecs.js';
import { Sfx } from './audio.js';
import { I18n } from './i18n.js';
const W = 640, H = 480;
const HERO_R = 34;
// ---------- card model (shared, unit-tested rules in cardrules.ts) ----------
import { freshDeck, shuffle } from './cardrules.js';
// ---------- game ----------
class CardGame {
    game;
    sfx = new Sfx();
    /** polite aria-live region announcing canvas state (turn/hp/hand) for screen readers */
    statusEl;
    lastStatus = '';
    i18n = new I18n({
        base: 'en',
        initial: 'en',
        storageKey: 'easy-engine:locale',
        tables: {
            en: { enemy: 'Enemy', you: 'You', hp: 'HP {v}', mana: 'Mana {a}/{b}', endTurn: 'End Turn', enemyTurn: 'Enemy…', win: 'YOU WIN', lose: 'YOU LOSE', restart: '(click to restart)', lang: 'Lang', statusSummary: 'Turn: {turn}. Your HP {php}, enemy HP {ehp}. Hand {hand}, board {board}.' },
            zh: { enemy: '敌方', you: '你', hp: '生命 {v}', mana: '法力 {a}/{b}', endTurn: '结束回合', enemyTurn: '敌方…', win: '你赢了', lose: '你输了', restart: '（点击重新开始）', lang: '语言', statusSummary: '回合：{turn}。我方生命 {php}，敌方生命 {ehp}。手牌 {hand}，场上 {board}。' },
            ar: { enemy: 'العدو', you: 'أنت', hp: 'الصحة {v}', mana: 'المانا {a}/{b}', endTurn: 'إنهاء الدور', enemyTurn: 'العدو…', win: 'فزت', lose: 'خسرت', restart: '(انقر لإعادة البدء)', lang: 'اللغة', statusSummary: 'الدور: {turn}. صحتك {php}، صحة العدو {ehp}. اليد {hand}، اللوح {board}.' },
            ja: { enemy: '敵', you: 'あなた', hp: 'HP {v}', mana: 'マナ {a}/{b}', endTurn: 'ターン終了', enemyTurn: '敵…', win: '勝利', lose: '敗北', restart: '（クリックで再開始）', lang: '言語', statusSummary: 'ターン: {turn}。自分のHP {php}、敵HP {ehp}。手札 {hand}、場 {board}。' },
            de: { enemy: 'Gegner', you: 'Du', hp: 'LP {v}', mana: 'Mana {a}/{b}', endTurn: 'Zug beenden', enemyTurn: 'Gegner…', win: 'GEWONNEN', lose: 'VERLOREN', restart: '(klicken zum Neustart)', lang: 'Sprache', statusSummary: 'Zug: {turn}. Deine LP {php}, Gegner-LP {ehp}. Hand {hand}, Feld {board}.' },
        },
        rtl: ['ar'],
    });
    /** translate helper bound to the game's i18n */
    t(k, p) { return this.i18n.t(k, p); }
    /** cycle en -> zh -> ar -> ja -> de -> en */
    cycleLocale() { const o = ['en', 'zh', 'ar', 'ja', 'de']; this.i18n.setLocale(o[(o.indexOf(this.i18n.locale) + 1) % o.length]); }
    player;
    enemy;
    turn = 'player';
    over;
    T = 0;
    sel;
    // drag
    drag;
    arrowEnts = [];
    ghostEnts = [];
    newGame() {
        const p = { hp: 30, mana: 1, maxmana: 1, deck: shuffle(freshDeck()), hand: [], board: [] };
        const e = { hp: 30, mana: 0, maxmana: 0, deck: shuffle(freshDeck()), hand: [], board: [] };
        for (let i = 0; i < 4; i++) {
            p.hand.push(p.deck.pop());
            e.hand.push(e.deck.pop());
        }
        this.player = p;
        this.enemy = e;
        this.turn = 'player';
        this.over = undefined;
        this.sel = undefined;
        this.drag = undefined;
    }
    // ----- layout -----
    enemyHeroPos() { return { x: W / 2, y: 44 }; }
    playerHeroPos() { return { x: 58, y: H - 70 }; }
    handLayout(n) {
        const HAND_W = 76, gap = 6, L = 118, R = W - 140;
        const avail = R - L;
        let cw = HAND_W;
        if (n * cw + (n - 1) * gap > avail)
            cw = Math.max(40, (avail - (n - 1) * gap) / n);
        const total = n * cw + (n - 1) * gap;
        const sx = L + (avail - total) / 2 + cw / 2;
        return { cw, sx, gap };
    }
    handPos(i, n) {
        const { cw, sx, gap } = this.handLayout(n);
        return { x: sx + (i - 1) * (cw + gap), y: H - 72, cw };
    }
    boardPos(i, n, side) {
        const sp = 80, total = (n - 1) * sp;
        const sx = W / 2 - total / 2;
        return { x: sx + (i - 1) * sp, y: side === 'player' ? H - 155 : 150 };
    }
    enemyTargetAt(x, y) {
        const h = this.enemyHeroPos();
        if (Math.hypot(x - h.x, y - h.y) <= HERO_R + 18)
            return { type: 'hero' };
        const n = this.enemy.board.length;
        for (let i = 0; i < n; i++) {
            const p = this.boardPos(i + 1, n, 'enemy');
            if (Math.abs(x - p.x) <= 34 && Math.abs(y - p.y) <= 46)
                return { type: 'minion', idx: i, minion: this.enemy.board[i] };
        }
        return undefined;
    }
    // ----- model ops -----
    removeHand(card) { const i = this.player.hand.indexOf(card); if (i >= 0)
        this.player.hand.splice(i, 1); }
    playMinion(card) {
        if (this.player.board.length >= 7)
            return;
        this.removeHand(card);
        this.player.mana -= card.cost;
        this.sfx.play('play');
        this.player.board.push({ uid: card.uid, name: card.name, atk: card.atk ?? 0, hp: card.hp ?? 0, color: card.color, exhausted: true, born: this.T });
    }
    castDamage(card, tx, ty, target) {
        this.removeHand(card);
        this.player.mana -= card.cost;
        this.sfx.play('hit');
        const d = card.dmg ?? 0;
        if (target.type === 'hero') {
            this.enemy.hp -= d;
            this.pop(`-${d}`, this.enemyHeroPos().x, 44, 0xffd27a);
        }
        else {
            target.minion.hp -= d;
            this.pop(`-${d}`, tx, ty, 0xffd27a);
            if (target.minion.hp <= 0)
                this.enemy.board = this.enemy.board.filter(m => m !== target.minion);
        }
    }
    castHeal(card) {
        this.removeHand(card);
        this.player.mana -= card.cost;
        this.sfx.play('heal');
        this.player.hp = Math.min(30, this.player.hp + (card.heal ?? 0));
        this.pop(`+${card.heal ?? 0}`, this.playerHeroPos().x, this.playerHeroPos().y, 0x7ee787);
    }
    playerAttack(m, target) {
        if (m.exhausted)
            return;
        m.exhausted = true;
        this.sfx.play('attack');
        if (target.type === 'hero') {
            this.enemy.hp -= m.atk;
            this.pop(`-${m.atk}`, this.enemyHeroPos().x, 44, 0xff6b6b);
        }
        else {
            const e = target.minion;
            e.hp -= m.atk;
            m.hp -= e.atk;
            const ep = this.boardPos(target.idx + 1, this.enemy.board.length, 'enemy');
            this.pop(`-${m.atk}`, ep.x, ep.y, 0xff6b6b);
            if (e.hp <= 0)
                this.enemy.board = this.enemy.board.filter(x => x !== e);
            if (m.hp <= 0)
                this.player.board = this.player.board.filter(x => x !== m);
        }
    }
    endTurn() {
        if (this.turn !== 'player')
            return;
        this.sel = undefined;
        this.turn = 'enemy';
        this.sfx.play('turn');
        for (const m of this.player.board)
            m.exhausted = false;
        this.enemy.maxmana = Math.min(10, this.enemy.maxmana + 1);
        this.enemy.mana = this.enemy.maxmana;
        this.drawFrom(this.enemy, 1);
        const idx = this.enemy.hand.findIndex(c => c.kind === 'minion' && c.cost <= this.enemy.mana);
        if (idx >= 0 && this.enemy.board.length < 7) {
            const c = this.enemy.hand.splice(idx, 1)[0];
            this.enemy.mana -= c.cost;
            this.enemy.board.push({ uid: c.uid, name: c.name, atk: c.atk ?? 0, hp: c.hp ?? 0, color: c.color, exhausted: true, born: this.T });
        }
        for (let i = this.enemy.board.length - 1; i >= 0; i--) {
            const m = this.enemy.board[i];
            if (!m.exhausted) {
                m.exhausted = true;
                if (this.player.board.length > 0) {
                    const t = this.player.board[0];
                    t.hp -= m.atk;
                    m.hp -= t.atk;
                    const bp = this.boardPos(1, this.player.board.length, 'player');
                    this.pop(`-${m.atk}`, bp.x, bp.y, 0xff6b6b);
                    if (t.hp <= 0)
                        this.player.board.shift();
                    if (m.hp <= 0)
                        this.enemy.board.splice(i, 1);
                }
                else {
                    this.player.hp -= m.atk;
                    this.pop(`-${m.atk}`, this.playerHeroPos().x, this.playerHeroPos().y, 0xff6b6b);
                }
            }
        }
        this.player.maxmana = Math.min(10, this.player.maxmana + 1);
        this.player.mana = this.player.maxmana;
        this.drawFrom(this.player, 1);
        this.turn = 'player';
    }
    drawFrom(side, n) { for (let i = 0; i < n; i++)
        if (side.deck.length && side.hand.length < 7)
            side.hand.push(side.deck.pop()); }
    // ----- input -----
    press(x, y) {
        if (this.over) {
            this.newGame();
            return;
        }
        if (x >= W - 64 - 58 && x <= W - 64 + 58 && y >= H - 24 - 22 && y <= H - 24 + 22) {
            this.endTurn();
            return;
        }
        if (this.turn !== 'player')
            return;
        if (this.sel) {
            const t = this.enemyTargetAt(x, y);
            if (t) {
                if (this.sel.kind === 'attacker')
                    this.playerAttack(this.sel.minion, t);
                else
                    this.castDamage(this.sel.card, x, y, t);
                this.sel = undefined;
                return;
            }
        }
        // hand card?
        const n = this.player.hand.length;
        for (let i = 0; i < n; i++) {
            const p = this.handPos(i + 1, n);
            if (Math.abs(x - p.x) <= p.cw / 2 && Math.abs(y - p.y) <= 52) {
                const card = this.player.hand[i];
                if (card.cost > this.player.mana)
                    return;
                this.drag = { kind: 'play', card, ox: x, oy: y };
                return;
            }
        }
        // own minion? (attacker)
        const bn = this.player.board.length;
        for (let i = 0; i < bn; i++) {
            const p = this.boardPos(i + 1, bn, 'player');
            if (Math.abs(x - p.x) <= 34 && Math.abs(y - p.y) <= 46) {
                const m = this.player.board[i];
                if (!m.exhausted)
                    this.drag = { kind: 'attack', minion: m, ox: x, oy: y };
                return;
            }
        }
    }
    release(x, y, moved) {
        const d = this.drag;
        this.drag = undefined;
        if (!d)
            return;
        if (d.kind === 'play') {
            const card = d.card;
            if (card.kind === 'spell') {
                if (card.heal) {
                    this.castHeal(card);
                    return;
                }
                const t = this.enemyTargetAt(x, y);
                if (t)
                    this.castDamage(card, x, y, t);
                else if (!moved)
                    this.sel = { kind: 'spell', card };
                return;
            }
            if (!moved || y < H - 150)
                this.playMinion(card);
            return;
        }
        // attack
        const t = this.enemyTargetAt(x, y);
        if (t)
            this.playerAttack(d.minion, t);
        else if (!moved)
            this.sel = { kind: 'attacker', minion: d.minion };
    }
    // ----- per-frame render (rebuild lightweight entities each frame is fine at this scale) -----
    pool = [];
    pi = 0;
    next() {
        let e = this.pool[this.pi];
        if (!e) {
            e = this.game.world.spawn();
            this.pool.push(e);
        }
        e.alive = true;
        e.transform.pos.x = 0;
        e.transform.pos.y = 0;
        e.transform.rot = 0;
        this.pi++;
        return e;
    }
    plate(x, y, w, h, tint, z, radius = 10, alpha = 1) {
        const e = this.next();
        e.transform.pos.x = x;
        e.transform.pos.y = y;
        e.sprite = sprite({ w, h, tint, radius, alpha, z });
        e.text = undefined;
        e.data.hidden = false;
        return e;
    }
    label(x, y, str, size, color, z, alpha = 1, bold = false) {
        const e = this.next();
        e.transform.pos.x = x;
        e.transform.pos.y = y;
        e.sprite = sprite({ w: 0, h: 0, z });
        e.text = text(str, { size, color, z, alpha, bold });
        return e;
    }
    seg(x0, y0, x1, y1, color, z, thick = 5, alpha = 0.95) {
        const dx = x1 - x0, dy = y1 - y0;
        const len = Math.hypot(dx, dy);
        if (len < 0.5)
            return;
        const e = this.plate((x0 + x1) / 2, (y0 + y1) / 2, len, thick, color, z, 2, alpha);
        e.transform.rot = Math.atan2(dy, dx);
    }
    /** Dashed quadratic-curve arrow (bows upward) from origin to the pointer, with a winged head. */
    drawArrow(x0, y0, x1, y1, color) {
        const dx = x1 - x0, dy = y1 - y0, dist = Math.hypot(dx, dy);
        if (dist < 8)
            return;
        // control point: midpoint pushed perpendicular for a gentle bow
        const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
        const bow = Math.min(70, dist * 0.28) * (dx >= 0 ? 1 : -1);
        const cx = mx - (dy / dist) * bow;
        const cy = my + (dx / dist) * bow;
        const at = (t) => {
            const it = 1 - t;
            return { x: it * it * x0 + 2 * it * t * cx + t * t * x1, y: it * it * y0 + 2 * it * t * cy + t * t * y1 };
        };
        const N = 32;
        // walk the curve, drawing dashes of fixed arc length
        let travelled = 0, drawing = true, dashAcc = 0;
        let prev = at(0);
        const DASH = 10, GAP = 8;
        for (let i = 1; i <= N; i++) {
            const cur = at(i / N);
            const segLen = Math.hypot(cur.x - prev.x, cur.y - prev.y);
            if (drawing)
                this.seg(prev.x, prev.y, cur.x, cur.y, color, 240, 5, 0.95);
            dashAcc += segLen;
            if (drawing && dashAcc >= DASH) {
                drawing = false;
                dashAcc = 0;
            }
            else if (!drawing && dashAcc >= GAP) {
                drawing = true;
                dashAcc = 0;
            }
            prev = cur;
            travelled += segLen;
            if (travelled > dist - 20)
                break; // leave room for the head
        }
        // arrowhead aligned to the curve's tangent near the tip
        const tip = at(1), before = at(0.92);
        const ang = Math.atan2(tip.y - before.y, tip.x - before.x);
        this.seg(tip.x, tip.y, tip.x - 18 * Math.cos(ang - 0.45), tip.y - 18 * Math.sin(ang - 0.45), color, 241, 6, 1);
        this.seg(tip.x, tip.y, tip.x - 18 * Math.cos(ang + 0.45), tip.y - 18 * Math.sin(ang + 0.45), color, 241, 6, 1);
    }
    pops = [];
    pop(str, x, y, color) { this.pops.push({ x, y, str, color, age: 0 }); }
    draw(dt) {
        this.pi = 0;
        // heroes
        const h = this.enemyHeroPos();
        this.plate(h.x, h.y, HERO_R * 2, HERO_R * 2, 0x5a2222, 60, HERO_R);
        this.label(h.x, h.y, String(this.enemy.hp), 26, 0xffffff, 70, 1, true);
        this.label(h.x, h.y + HERO_R + 14, this.t('enemy'), 12, 0xffb0b0, 70);
        this.label(h.x + HERO_R + 12, h.y - 6, this.t('hp', { v: this.enemy.hp }), 13, 0xffc0c0, 70);
        this.label(h.x + HERO_R + 12, h.y + 10, this.t('mana', { a: this.enemy.mana, b: this.enemy.maxmana }), 13, 0x8ab4ff, 70);
        const p = this.playerHeroPos();
        this.plate(p.x, p.y, HERO_R * 2, HERO_R * 2, 0x1d4a2a, 60, HERO_R);
        this.label(p.x, p.y, String(this.player.hp), 26, 0xffffff, 70, 1, true);
        this.label(p.x, p.y + HERO_R + 14, this.t('you'), 12, 0xa8ffbf, 70);
        this.label(p.x + HERO_R + 12, p.y - 6, this.t('hp', { v: this.player.hp }), 13, 0x9affb0, 70);
        this.label(p.x + HERO_R + 12, p.y + 10, this.t('mana', { a: this.player.mana, b: this.player.maxmana }), 13, 0x8ab4ff, 70);
        const hover = this.drag ? this.enemyTargetAt(this.game.input.pointer.x, this.game.input.pointer.y) : undefined;
        // enemy minions
        const en = this.enemy.board.length;
        this.enemy.board.forEach((m, i) => {
            const b = this.boardPos(i + 1, en, 'enemy');
            let a = 1, dy = 0;
            if (m.born) {
                const age = this.T - m.born;
                if (age < 0.22) {
                    const k = Ease.outQuad(age / 0.22);
                    a = k;
                    dy = (1 - k) * -18;
                }
                else
                    m.born = 0;
            }
            this.plate(b.x, b.y, 60, 80, m.color, 20, 10, a);
            if (hover && hover.type === 'minion' && hover.idx === i)
                this.plate(b.x, b.y, 66, 86, 0xff5555, 21, 12, 0.85);
            this.label(b.x, b.y - 26 + dy, m.name, 10, 0xffffff, 30, a);
            this.label(b.x - 18, b.y + 24 + dy, String(m.atk), 14, 0xffe08a, 30, a);
            this.label(b.x + 18, b.y + 24 + dy, String(m.hp), 14, 0xff9a9a, 30, a);
        });
        if (hover && hover.type === 'hero')
            this.plate(h.x, h.y, HERO_R * 2 + 8, HERO_R * 2 + 8, 0xff5555, 61, HERO_R + 4, 0.8);
        // player minions
        const pn = this.player.board.length;
        this.player.board.forEach((m, i) => {
            const b = this.boardPos(i + 1, pn, 'player');
            let a = 1, dy = 0;
            if (m.born) {
                const age = this.T - m.born;
                if (age < 0.25) {
                    const k = Ease.outQuad(age / 0.25);
                    a = k;
                    dy = (1 - k) * -26;
                }
                else
                    m.born = 0;
            }
            this.plate(b.x, b.y + dy, 60, 80, m.color, 20, 10, a);
            if ((this.sel?.kind === 'attacker' && this.sel.minion === m))
                this.plate(b.x, b.y + dy, 68, 88, 0x7ee787, 21, 12, 0.9);
            else if (!m.exhausted && this.turn === 'player' && !this.over)
                this.plate(b.x, b.y + dy, 66, 86, 0x7ee787, 19, 12, 0.5);
            this.label(b.x, b.y - 26 + dy, m.name, 10, 0xffffff, 30, a);
            this.label(b.x - 18, b.y + 24 + dy, String(m.atk), 14, 0xffe08a, 30, a);
            this.label(b.x + 18, b.y + 24 + dy, String(m.hp), 14, 0xff9a9a, 30, a);
        });
        // hand
        const hn = this.player.hand.length;
        this.player.hand.forEach((c, i) => {
            const hp = this.handPos(i + 1, hn);
            const dragging = this.drag?.kind === 'play' && this.drag.card === c;
            const a = c.cost <= this.player.mana ? 1 : 0.55;
            const lift = (this.sel?.kind === 'spell' && this.sel.card === c) ? 16 : 0;
            if (dragging)
                return; // the dragged card is drawn as the ghost at the pointer
            this.plate(hp.x, hp.y - lift, hp.cw, 104, c.color, 10, 10, a);
            this.plate(hp.x - hp.cw / 2 + 6, hp.y - lift - 52 + 6, 22, 22, 0x2f6fd0, 16, 11, a);
            this.label(hp.x - hp.cw / 2 + 6, hp.y - lift - 52 + 6, String(c.cost), 13, 0xffffff, 17, a, true);
            this.label(hp.x, hp.y - lift - 34, c.name, 12, 0xffffff, 15, a);
            if (c.kind === 'spell')
                this.label(hp.x, hp.y - lift + 30, c.dmg ? `DMG ${c.dmg}` : `HEAL ${c.heal ?? 0}`, 14, c.dmg ? 0xffd27a : 0x9affc0, 15, a);
            else {
                this.label(hp.x - 20, hp.y - lift + 34, String(c.atk), 16, 0xffe08a, 15, a);
                this.label(hp.x + 20, hp.y - lift + 34, String(c.hp), 16, 0xff9a9a, 15, a);
            }
        });
        // end turn button
        const bt = this.turn === 'player';
        this.plate(W - 64, H - 24, 116, 44, bt ? 0x1f6feb : 0x25303d, 70, 10, 1);
        this.label(W - 64, H - 24, bt ? this.t('endTurn') : this.t('enemyTurn'), 14, 0xffffff, 71);
        // drag ghost + arrow
        if (this.drag) {
            const gx = this.game.input.pointer.x, gy = this.game.input.pointer.y;
            if (this.drag.kind === 'play') {
                const c = this.drag.card;
                const col = c.kind === 'minion' ? 0x8effa0 : (hover ? 0xff4d4d : 0x9ad0ff);
                this.drawArrow(this.drag.ox, this.drag.oy, gx, gy, col);
                this.plate(gx, gy, 70, 96, c.color, 250, 10, 0.92);
                this.label(gx, gy - 28, c.name, 12, 0xffffff, 251);
                if (c.kind === 'spell')
                    this.label(gx, gy + 28, c.dmg ? `DMG ${c.dmg}` : `HEAL ${c.heal ?? 0}`, 14, c.dmg ? 0xffd27a : 0x9affc0, 251);
                else {
                    this.label(gx - 20, gy + 30, String(c.atk), 15, 0xffe08a, 251);
                    this.label(gx + 20, gy + 30, String(c.hp), 15, 0xff9a9a, 251);
                }
            }
            else {
                this.drawArrow(this.drag.ox, this.drag.oy, gx, gy, hover ? 0xff4d4d : 0x8effa0);
            }
        }
        // floating numbers
        for (let i = this.pops.length - 1; i >= 0; i--) {
            const f = this.pops[i];
            f.age += dt;
            const k = f.age / 0.9;
            if (k >= 1) {
                this.pops.splice(i, 1);
                continue;
            }
            this.label(f.x, f.y - 30 * k, f.str, 22, f.color, 260, 1 - k, true);
        }
        // hide unused pooled entities
        for (let i = this.pi; i < this.pool.length; i++) {
            const e = this.pool[i];
            if (e.sprite) {
                e.sprite.w = 0;
                e.sprite.h = 0;
            }
            if (e.text)
                e.text.content = '';
        }
        if (this.over) {
            this.plate(W / 2, H / 2, 300, 120, 0x000000, 300, 16, 0.7);
            this.label(W / 2, H / 2 - 20, this.over === 'win' ? this.t('win') : this.t('lose'), 44, this.over === 'win' ? 0x7ee787 : 0xff7b72, 301, 1, true);
            this.label(W / 2, H / 2 + 24, this.t('restart'), 14, 0xcccccc, 301);
        }
    }
    // ----- keyboard operability (canvas controls are focusable via the canvas element) -----
    keydownBound = false;
    bindKeys() {
        if (this.keydownBound)
            return;
        this.keydownBound = true;
        addEventListener('keydown', (e) => {
            if (e.key === 'l' || e.key === 'L') {
                this.cycleLocale();
                e.preventDefault();
                return;
            }
            if (this.over) {
                if (e.key === 'Enter' || e.key === ' ') {
                    this.newGame();
                    e.preventDefault();
                }
                return;
            }
            if (e.key >= '1' && e.key <= '9') {
                const i = parseInt(e.key, 10) - 1;
                this.playHandIndex(i);
                e.preventDefault();
            }
            else if (e.key === 'e' || e.key === 'E' || e.key === ' ' || e.key === 'Enter') {
                this.endTurn();
                e.preventDefault();
            }
        });
    }
    /** Called at start of each tick; ensures keys are bound (idempotent). Kept tiny so it's cheap. */
    handleKeyboard() { this.bindKeys(); }
    /** Play the hand card at index i (keyboard alternative to drag). Returns true if it played. */
    playHandIndex(i) {
        if (this.turn !== 'player' || this.over)
            return false;
        const card = this.player.hand[i];
        if (!card || card.cost > this.player.mana)
            return false;
        if (card.kind === 'minion') {
            this.playMinion(card);
            return true;
        }
        if (card.heal) {
            this.castHeal(card);
            return true;
        }
        // damage spell needs a target; keyboard picks the first enemy minion else the hero
        if (this.enemy.board.length > 0)
            this.castDamage(card, this.enemyHeroPos().x, this.enemyHeroPos().y, { type: 'minion', minion: this.enemy.board[0] });
        else
            this.castDamage(card, this.enemyHeroPos().x, this.enemyHeroPos().y, { type: 'hero' });
        return true;
    }
    /** Rendered rect of the End Turn button (for a11y/touch-target assertions). */
    endTurnButtonRect() { return { x: W - 64 - 58, y: H - 26 - 22, w: 116, h: 44 }; }
    /** Rendered rects of the hand cards (centre + size) for a11y/touch-target assertions. */
    handCardRects() {
        const n = this.player.hand.length;
        const out = [];
        for (let i = 0; i < n; i++) {
            const p = this.handPos(i + 1, n);
            out.push({ x: p.x, y: p.y, w: p.cw, h: 104 });
        }
        return out;
    }
    update(dt) {
        this.T += dt;
        this.handleKeyboard();
        const ptr = this.game.input.pointer;
        if (ptr.down)
            this.press(ptr.x, ptr.y);
        if (ptr.up) {
            this.release(ptr.x, ptr.y, ptr.dragging);
            // process the release after computing drag-moved (dragging cleared on endFrame)
        }
        if (!this.over) {
            if (this.enemy.hp <= 0) {
                this.over = 'win';
                this.sfx.play('win');
            }
            else if (this.player.hp <= 0) {
                this.over = 'lose';
                this.sfx.play('lose');
            }
        }
        this.draw(dt);
        this.announce();
    }
    /** Build a localized status summary and push it to the aria-live region when it changes. */
    announce() {
        if (!this.statusEl)
            return;
        const t = (k, p) => this.i18n.t(k, p);
        const turnWord = t(this.turn === 'player' ? 'you' : 'enemy');
        const text = t('statusSummary', {
            turn: turnWord, php: this.player.hp, ehp: this.enemy.hp, hand: this.player.hand.length, board: this.player.board.length,
        });
        if (text !== this.lastStatus) {
            this.statusEl.textContent = text;
            this.lastStatus = text;
        }
    }
}
// ---------- boot ----------
async function main() {
    const game = await Game.create({ width: W, height: H, background: '#0b0e11' });
    const g = new CardGame();
    g.game = game;
    g.newGame();
    // scale to fit window; Game.watchResize owns resize + orientationchange handling
    const stage = document.getElementById('stage');
    game.mount(stage);
    game.watchResize(stage);
    // unlock WebAudio on the first user gesture (mobile/Safari requirement)
    const unlock = () => { g.sfx.unlock(); };
    const canvas = game.app.canvas;
    canvas.addEventListener('pointerdown', unlock, { once: true });
    canvas.addEventListener('touchstart', unlock, { once: true, passive: true });
    // accessibility: a polite live region summarising canvas game state for screen readers
    const sr = document.createElement('div');
    sr.id = 'cardgame-status';
    sr.setAttribute('role', 'status');
    sr.setAttribute('aria-live', 'polite');
    sr.setAttribute('aria-atomic', 'true');
    sr.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap';
    document.body.appendChild(sr);
    g.statusEl = sr;
    game.start({
        update: (dt) => g.update(dt),
        hitTest: (x, y) => game.hitTestPoint(x, y),
    });
    window.__cardgame = {
        get locale() { return g.i18n.locale; },
        setLocale(l) { return g.i18n.setLocale(l); },
        cycleLocale() { g.cycleLocale(); return g.i18n.locale; },
        /** localized UI strings currently in effect (for e2e assertions) */
        labels() { return { endTurn: g.i18n.t('endTurn'), enemy: g.i18n.t('enemy'), you: g.i18n.t('you'), hp: g.i18n.t('hp', { v: 30 }), mana: g.i18n.t('mana', { a: 1, b: 2 }) }; },
        /** the End Turn button label actually rendered this frame (find the text entity at the button pos) */
        endTurnLabel() { const e = [...game.world.iterate()].find((x) => x.text && Math.abs(x.transform.pos.x - (W - 64)) < 2 && Math.abs(x.transform.pos.y - (H - 24)) < 2); return e ? e.text.content : ''; },
        get state() { return { turn: g.turn, over: g.over, php: g.player.hp, ehp: g.enemy.hp, pmana: g.player.mana, hand: g.player.hand.map(c => c.name), pboard: g.player.board.length, eboard: g.enemy.board.length }; },
        endTurnButtonRect: () => g.endTurnButtonRect(),
        handCardRects: () => g.handCardRects(),
        playHandIndex: (i) => g.playHandIndex(i),
        get turn() { return g.turn; },
        statusText() { return g.statusEl ? (g.statusEl.textContent || '') : ''; },
        g,
    };
}
main().catch(err => { console.error(err); document.body.innerHTML = `<pre style="color:#f66;padding:20px">${err}</pre>`; });
//# sourceMappingURL=cardbattle.js.map