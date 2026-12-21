// PixiJS game-table view — THE renderer for every game (no DOM drawing mode).
//
// It takes the solved table from layout.ts (pure data: positioned items) and draws the whole stage on a
// PixiJS canvas using the same Chogan design tokens as the rest of the app (warm surface cards, soft
// borders, pastel accents, wood chess squares, green legal-target dots). The DOM only keeps a transparent
// hit layer (positioned boxes with data attributes) for clicks / target picking, plus the floating action
// menu and the dashed target arrow — no card faces, pieces or boards are drawn in DOM.
import { Application, Container, Graphics, Sprite, Text, TextStyle, Assets } from 'pixi.js';
import type { GameView } from './cardengine/games/module.js';
import type { SolvedTable, SolvedItem } from './layout.js';
import type { ActionView } from './presentation.js';

export interface PixiUiState { selected: Set<number>; target: number | null; activeAction: string | null }

interface StageCtx { solved: SolvedTable; view: GameView; ui: PixiUiState; actions: (ActionView | { type: string; label: string })[]; selectAction?: ActionView; targetAction?: ActionView }
interface Stage { app: Application; canvas: HTMLCanvasElement; container: Container; live: boolean; gen: number; last?: StageCtx; raf?: number; sig?: string; prev?: Map<string, { x: number; y: number; w: number; h: number }>; animRaf?: number; animStart?: number }
const stages = new WeakMap<HTMLElement, Stage>();
const texReady = new Map<string, unknown>();
const texCache = new Map<string, Promise<unknown>>();
const texWaiting = new Map<string, Promise<unknown>>();

function css(name: string, fallback: string): string {
  try { const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim(); return v || fallback; } catch { return fallback; }
}
function hex(c: string, fallback: number): number {
  try {
    if (/^#[0-9a-f]{3}$/i.test(c)) c = '#' + c[1]! + c[1]! + c[2]! + c[2]! + c[3]! + c[3]!;
    const m = /^#([0-9a-f]{6})/i.exec(c); if (!m) return fallback; return parseInt(m[1]!, 16);
  } catch { return fallback; }
}
function mix(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
  const br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
  return (Math.round(ar + (br - ar) * t) << 16) | (Math.round(ag + (bg - ag) * t) << 8) | Math.round(ab + (bb - ab) * t);
}
interface Palette { bg: number; surface: number; surface2: number; surface3: number; line: number; text: number; dim: number; accent: number; accentSoft: number; good: number; goodSoft: number; dark: boolean; font: string }
function palette(): Palette {
  const dark = css('--c-bg', '#FBF6EF').toLowerCase() === '#15120e';
  return {
    bg: hex(css('--c-bg', '#FBF6EF'), 0xFBF6EF), surface: hex(css('--c-surface', '#FFFFFF'), 0xFFFFFF), surface2: hex(css('--c-surface-2', '#F7F1E8'), 0xF7F1E8), surface3: hex(css('--c-surface-3', '#EFE6D9'), 0xEFE6D9),
    line: hex(css('--c-line', '#E7DACA'), 0xE7DACA), text: hex(css('--c-text', '#2C2620'), 0x2C2620), dim: hex(css('--c-text-dim', '#766A5D'), 0x766A5D),
    accent: hex(css('--c-accent', '#E07A5F'), 0xE07A5F), accentSoft: hex(css('--c-accent-soft', '#FBE7DF'), 0xFBE7DF),
    good: hex(css('--c-good', '#5C9A6B'), 0x5C9A6B), goodSoft: hex(css('--c-good-soft', '#E1F0E4'), 0xE1F0E4), dark,
    font: 'system-ui, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif',
  };
}

function cardArt(it: SolvedItem): string | null {
  const name = String(it.name ?? ''); const rank = String(it.rank ?? ''); const suit = String(it.suit ?? '').toLowerCase();
  if (/joker/i.test(name) || /joker/i.test(rank)) return /red|红/i.test(name + rank) ? './cards/red_joker.png' : './cards/black_joker.png';
  if (/大王/.test(name)) return './cards/red_joker.png'; if (/小王/.test(name)) return './cards/black_joker.png';
  const su = String(it.suit ?? '');
  const suitWord = /[♠]|spade|^s$/i.test(su) ? 'spades' : /[♥]|heart|^h$/i.test(su) ? 'hearts' : /[♣]|club|^c$/i.test(su) ? 'clubs' : /[♦]|diamond|^d$/i.test(su) ? 'diamonds' : '';
  if (!suitWord) return null;
  let r = (rank || name).trim().toUpperCase().replace(/[♠♥♣♦]/g, '').trim();
  const map: Record<string, string> = { A: 'ace', J: 'jack', Q: 'queen', K: 'king', 1: 'ace' };
  const word = map[r] ?? (/^(2|3|4|5|6|7|8|9|10)$/.test(r) ? r : '');
  return word ? `./cards/${word}_of_${suitWord}.png` : null;
}
const UNO_TINTS: Record<string, number> = { red: 0xb3261e, yellow: 0xb08a00, green: 0x1e7a34, blue: 0x1b4dd8, wild: 0x333333 };

/** Ensure the Pixi canvas exists for `root`; draw `solved` on it. */
export function renderPixi(root: HTMLElement, stageEl: HTMLElement, solved: SolvedTable, view: GameView, ui: PixiUiState, actions: (ActionView | { type: string; label: string })[], selectAction: ActionView | undefined, targetAction: ActionView | undefined): void {
  let st = stages.get(root);
  if (!st) {
    const canvas = document.createElement('canvas');
    canvas.className = 'pixi-layer';
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:0;display:block;';
    const app = new Application();
    const container = new Container();
    const fresh: Stage = { app, canvas, container, live: false, gen: 0 };
    st = fresh;
    stages.set(root, st);
    const s: Stage = fresh;
    void app.init({ canvas, backgroundAlpha: 0, antialias: true, resolution: Math.min(2, window.devicePixelRatio || 1), autoDensity: false, width: 800, height: 450 }).then(() => {
      app.stage.addChild(container);
      s.live = true;
      root.classList.add('pixi-ready');
      if (s.last) scheduleDraw(s);
      // The canvas moves between fresh .table-stage elements on every render; observe ROOT (the stable
      // #board) and redraw at the current host size. A ResizeObserver on the stage element itself would
      // fire '0x0' when the old stage is detached (and stop observing the new one) — that is what made
      // the canvas stay at the 800x450 init size after a click.
      try {
        const ro = new ResizeObserver(() => { if (s.last && s.live) scheduleDraw(s); });
        ro.observe(root);
      } catch { /* */ }
    }).catch(() => { root.classList.add('pixi-failed'); });
  }
  const s: Stage = st!;
  // keep the previous item positions for the "card flies to the discard pile / hand" animation
  const prev = new Map<string, { x: number; y: number; w: number; h: number }>();
  if (s.last) for (const it of s.last.solved.items) prev.set(`${it.kind}:${it.uid}:${it.seat ?? ''}:${it.zone ?? ''}`, { x: it.x, y: it.y, w: it.w, h: it.h });
  s.prev = prev; s.animStart = typeof performance !== 'undefined' ? performance.now() : 0;
  s.last = { solved, view, ui, actions: actions as (ActionView | { type: string; label: string })[], ...(selectAction ? { selectAction } : {}), ...(targetAction ? { targetAction } : {}) };
  // move the canvas into the fresh stage element (it is re-created on every render)
  stageEl.appendChild(s.canvas);
  // Coalesce redraws into the next animation frame: rapid state updates (AI ticks, pointer moves, resize
  // bursts) then cost one WebGL draw per frame instead of many — this is what made board games flicker.
  scheduleDraw(s);
}

function scheduleDraw(st: Stage): void {
  if (!st.live || !st.last) return;
  if (st.raf !== undefined) return;
  st.raf = requestAnimationFrame(() => {
    st.raf = undefined;
    if (!st.live || !st.last) return;
    const host = st.canvas.parentElement;
    if (!host || !host.isConnected) return;
    // Play animation: cards whose position changed since the previous frame are interpolated over 300ms.
    const m = movedCards(st);
    if (m.length) { animate(st, m); return; }
    draw(st, st.last);
    // When freshly attached, layout may settle on the next frame: compare the stage size next frame
    // (only re-draw if it changed, so a steady board never redraws continuously).
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        const h = st.canvas.parentElement;
        if (!st.live || !st.last || !h || !h.isConnected) return;
        const W = Math.max(1, h.clientWidth), H = Math.max(1, h.clientHeight);
        if (W >= 8 && H >= 8 && (st.app.screen.width !== W || st.app.screen.height !== H)) scheduleDraw(st);
      });
    }
  });
}

interface MoveAnim { key: string; from: { x: number; y: number }; to: { x: number; y: number }; }

/** Cards that changed position between the last two solves (e.g. played from hand to the discard pile). */
function movedCards(st: Stage): MoveAnim[] {
  if (!st.last || !st.prev) return [];
  const out: MoveAnim[] = [];
  for (const it of st.last.solved.items) {
    if (it.kind !== 'card') continue;
    const key = `${it.kind}:${it.uid}:${it.seat ?? ''}:${it.zone ?? ''}`;
    const pr = st.prev.get(key);
    const nx = it.x + it.w / 2, ny = it.y + it.h / 2;
    if (pr) {
      const px = pr.x + pr.w / 2, py = pr.y + pr.h / 2;
      if (Math.abs(px - nx) > 0.01 || Math.abs(py - ny) > 0.01) out.push({ key, from: { x: px, y: py }, to: { x: nx, y: ny } });
    } else if (it.zone === 'table' || it.zone === 'table' || it.zone === 'discard') {
      // new card appeared in the centre (played from a hand or deck): fly in from the bottom centre
      out.push({ key, from: { x: 0.5, y: 0.98 }, to: { x: nx, y: ny } });
    }
  }
  return out.slice(0, 12);
}

function animate(st: Stage, moves: MoveAnim[]): void {
  const DURATION = 320;
  const start = performance.now();
  if (st.animRaf !== undefined) cancelAnimationFrame(st.animRaf);
  const tick = () => {
    if (!st.live || !st.last) { st.animRaf = undefined; return; }
    const t = Math.min(1, (performance.now() - start) / DURATION);
    const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    // shift the solved items temporarily towards their interpolated positions, draw, then restore
    const items = st.last.solved.items;
    const saved = items.map((it) => ({ x: it.x, y: it.y }));
    for (const mv of moves) {
      const it = items.find((i) => `${i.kind}:${i.uid}:${i.seat ?? ''}:${i.zone ?? ''}` === mv.key);
      if (!it) continue;
      const cx = mv.from.x + (mv.to.x - mv.from.x) * ease, cy = mv.from.y + (mv.to.y - mv.from.y) * ease;
      it.x = cx - it.w / 2; it.y = cy - it.h / 2;
    }
    draw(st, st.last);
    for (let i = 0; i < items.length; i++) { items[i]!.x = saved[i]!.x; items[i]!.y = saved[i]!.y; }
    if (t < 1) st.animRaf = requestAnimationFrame(tick);
    else { st.animRaf = undefined; st.prev = undefined; }
  };
  st.animRaf = requestAnimationFrame(tick);
}

function draw(st: Stage, ctx: StageCtx): void {
  const { app, canvas } = st;
  let { container } = st;
  const { solved, view, ui, selectAction, targetAction } = ctx;
  const host = canvas.parentElement;
  if (!host || !host.isConnected) return; // detached stage (a newer render replaced it)
  // Layout box (clientWidth/Height): getBoundingClientRect() is swapped by the forced-landscape CSS
  // rotation on portrait phones and would size the WebGL backing store to the wrong orientation.
  const W = Math.max(1, host.clientWidth); const H = Math.max(1, host.clientHeight);
  if (W < 8 || H < 8) { if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { if (st.live && st.last) scheduleDraw(st); }); return; }
  // Size the WebGL backing store to the stage box, but never set inline pixel width/height on the
  // canvas: the stylesheet keeps it at inset:0 / 100% of the stage, so it can never grow past its box
  // (an inline px size from an earlier, larger layout used to stick and misalign drawing vs hit boxes).
  if (app.screen.width !== W || app.screen.height !== H) app.renderer.resize(W, H);
  if (canvas.style.width) canvas.style.width = '';
  if (canvas.style.height) canvas.style.height = '';
  container.removeChildren().forEach((c) => c.destroy({ children: true }));
  // The WebGL canvas fills the whole viewport (100vw×100dvh). The solved layout is in normalized design
  // coordinates (0..1 of a 16:9 design): fit it uniformly inside the viewport (Unity CanvasScaler "fit"),
  // centred, and draw the surrounding letterbox as part of the canvas so the page is 100% Pixi.
  const bg = new Graphics();
  bg.rect(0, 0, W, H).fill({ color: palette().bg });
  container.addChild(bg);
  const aspect = (ctx.solved.design?.w ?? 1600) / Math.max(1, ctx.solved.design?.h ?? 900);
  const fitW = Math.min(W, H * aspect), fitH = fitW / aspect;
  const offX = (W - fitW) / 2, offY = (H - fitH) / 2;
  const stageBox = new Graphics();
  stageBox.roundRect(offX + 2, offY + 2, fitW - 4, fitH - 4, Math.min(18, fitW * 0.02)).fill({ color: palette().surface2, alpha: palette().dark ? 0.55 : 0.9 }).stroke({ color: palette().line, width: 1, alpha: 0.7 });
  container.addChild(stageBox);
  // world: the design space laid out into the fitted box (uniform scale — never deformed)
  const world = new Container();
  world.x = offX; world.y = offY;
  world.scale.set(fitW / W, fitH / H);
  container.addChild(world);
  const root = container; // keep the real root to remove old children on the next draw
  container = world;
  const W0 = W, H0 = H;
  // local drawing size: keep the original coordinate math (it.x*W) but scale via world; so set W=W0,H=H0
  void W0; void H0; void root;
  st.gen += 1;
  const gen = st.gen;
  let needsRedraw = false;
  const P = palette();
  // The Pixi canvas and the DOM hit layer share the SAME stage coordinates (0..1 of the stage box), so
  // the canvas must never apply an extra camera transform: any zoom here would make the drawn board
  // drift away from the clickable hit boxes (and "grow" after a re-render on phones).
  container.scale.set(1, 1);
  container.position.set(0, 0);
  const r = (x: number, y: number, w: number, h: number, rad: number) => Math.min(rad, w / 2, h / 2);

  // ---- board backing panel (gomoku / reversi / connect4): a soft card so the grid reads on any theme ----
  if (['gomoku', 'reversi', 'connect4'].includes(view.game)) {
    const cellItems = solved.items.filter((it) => it.kind === 'cell');
    if (cellItems.length) {
      const minX = Math.min(...cellItems.map((c) => c.x)) * W, minY = Math.min(...cellItems.map((c) => c.y)) * H;
      const maxX = Math.max(...cellItems.map((c) => c.x + c.w)) * W, maxY = Math.max(...cellItems.map((c) => c.y + c.h)) * H;
      const pad = Math.max(4, Math.min(W, H) * 0.012);
      const backing = new Graphics();
      backing.roundRect(minX - pad, minY - pad, maxX - minX + pad * 2, maxY - minY + pad * 2, 14)
        .fill({ color: view.game === 'reversi' ? (P.dark ? 0x1F3B2E : 0x2F8F6B) : (P.dark ? 0x2A241C : 0xE9C99A) })
        .stroke({ color: P.line, width: 1, alpha: 0.6 });
      container.addChild(backing);
    }
  }
  // ---- grid (gomoku lines/dots) ----
  const grid = new Graphics();
  for (const gd of solved.grids ?? []) {
    if (gd.kind === 'line') grid.moveTo(gd.x1 * W, gd.y1 * H).lineTo(gd.x2 * W, gd.y2 * H).stroke({ color: view.game === 'reversi' ? 0xFFFFFF : (P.dark ? 0xD8C7A8 : 0x5C4326), width: 1, alpha: 0.55 });
    else grid.circle(gd.x1 * W, gd.y1 * H, Math.max(1.5, W * 0.0025)).fill({ color: view.game === 'reversi' ? 0xFFFFFF : (P.dark ? 0xD8C7A8 : 0x5C4326), alpha: 0.7 });
  }
  container.addChild(grid);

  const selChoices = selectAction?.choices;
  const tgtTargets = targetAction?.target?.targets;
  const tgtKind = targetAction?.target?.kind;

  // preload card-face textures that are not in memory yet (async; redraw once loaded)
  for (const it of solved.items) {
    if (it.kind === 'card' && !it.faceDown) { const u = cardArt(it); if (u && !texReady.has(u)) { void loadTex(u).then(() => { if (st.last) scheduleDraw(st); }); } }
  }
  // ---- items ----
  for (const it of solved.items) {
    const x = it.x * W, y = it.y * H, w = it.w * W, h = it.h * H;
    const isCell = it.kind === 'cell'; const isPlate = it.kind === 'plate';
    const isCard = !isCell && !isPlate && it.kind === 'card';
    const hint = it.data && (it.data as { hint?: string }).hint;
    const selectable = !!selectAction && !isPlate && it.uid >= 0 && (!selChoices || selChoices.includes(it.uid));
    const targetable = !!targetAction && ((tgtKind === 'card' || tgtKind === 'seat-or-card') ? isCard : tgtKind === 'slot' ? isCell : false) && (!tgtTargets || tgtTargets.includes(it.uid));
    const selected = ui.selected.has(it.uid) || !!(it.data && (it.data as { selected?: boolean }).selected);
    const targeted = ui.target === it.uid;

    // ---------- cells (proxies for board squares/points) ----------
    if (isCell) {
      if (hint === 'dark' || hint === 'light') {
        const g = new Graphics();
        g.rect(x, y, w, h).fill({ color: hint === 'dark' ? 0xB58A63 : 0xEEDCBC });
        if (targetable) {
          g.rect(x, y, w, h).stroke({ color: P.good, width: Math.max(2, w * 0.05) });
          g.circle(x + w / 2, y + h / 2, Math.min(w, h) * 0.34).stroke({ color: P.good, width: Math.max(2, w * 0.07) });
          if (selected || targeted) g.rect(x, y, w, h).fill({ color: P.accent, alpha: 0.25 });
        }
        container.addChild(g);
      } else if (hint === 'drop') {
        // connect4: draw a ring hint on empty intersections of legal columns
        if (targetable) {
          const g = new Graphics();
          g.circle(x + w / 2, y + h / 2, Math.min(w, h) * 0.28).fill({ color: P.good, alpha: 0.22 }).stroke({ color: P.good, width: Math.max(1.5, w * 0.05), alpha: 0.9 });
          container.addChild(g);
        }
      } else if (targetable) {
        // gomoku / reversi: green dot (reversi ring when occupied-adjacent not needed)
        const g = new Graphics();
        g.circle(x + w / 2, y + h / 2, Math.min(w, h) * 0.13).fill({ color: P.good, alpha: 0.45 });
        container.addChild(g);
      }
      // faint board cell outline for grid-contained style boards is unnecessary: grid lines are drawn
      if (hint === 'dark' || hint === 'light') continue;
      // literal cell hint from reversi/gomoku? nothing else
      if (hint === 'drop') continue;
      if (targetable) continue;
      continue;
    }

    // ---------- plates (seat info): 无名杀-style seat card: round avatar + name + status + turn marker ----------
    if (isPlate) {
      const g = new Graphics();
      const you = it.seat === view.you;
      const pd = (it.data ?? {}) as { handCount?: number; alive?: boolean; actor?: boolean };
      const alive = pd.alive !== false;
      const actor = !!pd.actor;
      const rad = Math.min(h / 2, w * 0.06);
      const pillR = r(x, y, w, h, Math.min(h / 2, 20));
      g.roundRect(x, y, w, h, pillR).fill({ color: you ? P.accentSoft : P.surface, alpha: alive ? 1 : 0.55 });
      g.roundRect(x, y, w, h, pillR).stroke({ color: actor ? P.accent : (you ? P.accent : P.line), width: actor ? 2.5 : (you ? 1.5 : 1), alpha: alive ? 1 : 0.5 });
      container.addChild(g);
      const [nm, ...rest] = String(it.text ?? it.name ?? '').split('\n');
      const cy = y + h / 2;
      // circular avatar (initial / seat glyph) on the left
      const ax = x + h * 0.62, ar = Math.min(h * 0.36, 17);
      const av = new Graphics();
      const avCols = [0xE07A5F, 0x5C9A6B, 0x4C7FB8, 0xC8912F, 0x9B6BB0, 0xC8574B];
      const avCol = avCols[Math.abs(it.seat ?? 0) % avCols.length]!;
      av.circle(ax, cy, ar).fill({ color: alive ? avCol : 0x9A938A, alpha: alive ? 0.92 : 0.45 }).stroke({ color: 0xFFFFFF, width: 1.5, alpha: 0.85 });
      container.addChild(av);
      const nm0 = String(nm ?? it.name ?? '?').trim();
      const initial = /^P\d+$/i.test(nm0) ? nm0.slice(1) || '?' : nm0.slice(0, 1).toUpperCase();
      const at = new Text({ text: initial, style: new TextStyle({ fill: 0xFFFFFF, fontSize: Math.max(10, ar * 1.05), fontWeight: '800', fontFamily: P.font }) });
      at.anchor.set(0.5); at.x = ax; at.y = cy; container.addChild(at);
      // name + status
      const size = Math.max(10, Math.min(h * 0.34, 15));
      const tx = x + h * 1.15;
      const maxW = Math.max(10, w - h * 1.35);
      const nameTxt = (nm0 || '?') + (you ? '（你）' : '');
      const t = new Text({ text: nameTxt, style: new TextStyle({ fill: P.text, fontSize: size + 1, fontWeight: '800', fontFamily: P.font }) });
      t.anchor.set(0, 0.5); t.x = tx; t.y = h > 34 ? cy - h * 0.14 : cy;
      if (t.width > maxW * 0.72) t.scale.set((maxW * 0.72) / t.width);
      container.addChild(t);
      const stTxt = rest.filter(Boolean).join(' · ');
      if (stTxt && h > 26) {
        const st = new Text({ text: stTxt, style: new TextStyle({ fill: P.dim, fontSize: Math.max(9, size - 2), fontWeight: '700', fontFamily: P.font }) });
        st.anchor.set(0, 0.5); st.x = tx; st.y = cy + h * 0.24;
        if (st.width > maxW) st.scale.set(maxW / st.width);
        container.addChild(st);
      } else if (stTxt) {
        const st = new Text({ text: '  ' + stTxt, style: new TextStyle({ fill: P.dim, fontSize: Math.max(9, size - 2), fontWeight: '700', fontFamily: P.font }) });
        st.anchor.set(0, 0.5); st.x = tx + Math.min(t.width, maxW * 0.72) + 4; st.y = cy;
        container.addChild(st);
      }
      // turn marker: small play chevron on the right
      if (actor && alive) {
        const mk = new Graphics();
        mk.roundRect(x + w - h * 0.72, cy - h * 0.20, h * 0.40, h * 0.40, h * 0.20).fill({ color: P.accent });
        container.addChild(mk);
        const ch = new Text({ text: '▶', style: new TextStyle({ fill: 0xFFFFFF, fontSize: Math.max(8, h * 0.2), fontWeight: '800', fontFamily: P.font }) });
        ch.anchor.set(0.5); ch.x = x + w - h * 0.52; ch.y = cy; container.addChild(ch);
      }
      // hand-count badge for OTHER seats (all hidden-information hands show 手牌 N on the plate)
      const hc = pd.handCount ?? 0;
      if (!you && hc > 0) {
        const badge = new Graphics();
        const bw = Math.max(h * 0.7, 30), bh = Math.max(h * 0.34, 15);
        const bx = x + w - (actor ? h * 0.86 : 4) - bw, by = cy - bh / 2;
        badge.roundRect(bx, by, bw, bh, bh / 2).fill({ color: P.surface2 }).stroke({ color: P.line, width: 1 });
        container.addChild(badge);
        const bt = new Text({ text: `手牌 ${hc}`, style: new TextStyle({ fill: P.text, fontSize: Math.max(9, Math.min(bh * 0.72, 12)), fontWeight: '800', fontFamily: P.font }) });
        bt.anchor.set(0.5); bt.x = bx + bw / 2; bt.y = cy; if (bt.width > bw * 0.9) bt.scale.set((bw * 0.9) / bt.width); container.addChild(bt);
      }
      if (targetable) {
        const ring = new Graphics();
        ring.roundRect(x - 3, y - 3, w + 6, h + 6, pillR + 3).stroke({ color: targeted ? P.accent : P.good, width: 2.5, alpha: 0.95 });
        container.addChild(ring);
      }
      continue;
    }

    // ---------- transformed item holder (rotation for fans) ----------
    const holder = new Container();
    holder.x = x + w / 2; holder.y = y + h / 2;
    if (it.rotate) holder.angle = it.rotate;
    const halfW = w / 2, halfH = h / 2;

    if (it.shape === 'circle') {
      const g = new Graphics();
      const col = String(it.color ?? '');
      let fill = P.surface, stroke = P.line, ink = P.text;
      if (col === 'black') { fill = 0xFAF7F0; stroke = 0x3A332B; ink = 0x1B1A18; }
      else if (col === 'white') { fill = 0xFFFDF7; stroke = 0x2B2622; ink = 0x2B2622; }
      else if (col === 'red') { fill = 0xFFF6F0; stroke = 0xB3261E; ink = 0xB3261E; }
      const rad = Math.min(halfW, halfH);
      // soft shadow ring
      g.circle(0, 1.5, rad).fill({ color: 0x000000, alpha: P.dark ? 0.25 : 0.07 });
      g.circle(0, 0, rad).fill({ color: fill }).stroke({ color: stroke, width: Math.max(1.5, rad * 0.1) });
      holder.addChild(g);
      const label = String(it.glyph ?? it.name ?? '');
      if (label) {
        const t = new Text({ text: label.length > 2 ? label.slice(0, 2) : label, style: new TextStyle({ fill: ink, fontSize: Math.max(9, rad * 1.12), fontWeight: '800', fontFamily: P.font }) });
        t.anchor.set(0.5); holder.addChild(t);
      }
      if (selected) { const h2 = new Graphics(); h2.circle(0, 0, rad + 3).stroke({ color: P.accent, width: 3 }); holder.addChild(h2); }
      if (targetable) { const h2 = new Graphics(); h2.circle(0, 0, rad + 3).stroke({ color: P.good, width: 2.5, alpha: 0.95 }); holder.addChild(h2); }
      container.addChild(holder);
      continue;
    }

    if (isCard) {
      const g = new Graphics();
      const cardR = r(0, 0, w, h, Math.min(w, h) * 0.09);
      // shadow
      g.roundRect(-halfW, -halfH + 1.5, w, h, cardR).fill({ color: 0x000000, alpha: P.dark ? 0.3 : 0.08 });
      if (it.faceDown) {
        g.roundRect(-halfW, -halfH, w, h, cardR).fill({ color: P.dark ? 0x2A241C : 0xF1E8D8 }).stroke({ color: P.dark ? 0x4A3D2E : 0xCBBFA8, width: 1 });
        holder.addChild(g);
        // diagonal stripes clipped to the card shape
        const stripes = new Graphics();
        const step = Math.max(5, Math.min(w, h) * 0.16);
        for (let k = -Math.ceil(h / step); k < Math.ceil(w / step) + 2; k++) {
          const x0 = -halfW + k * step;
          stripes.moveTo(x0, halfH).lineTo(x0 + h, -halfH).stroke({ color: P.dark ? 0x3A3128 : 0xDCCFB9, width: Math.max(1, step * 0.28), alpha: 0.85 });
        }
        const backMask = new Graphics().roundRect(-halfW, -halfH, w, h, cardR).fill({ color: 0xffffff });
        holder.addChild(stripes); holder.addChild(backMask); stripes.mask = backMask;
        const border = new Graphics().roundRect(-halfW, -halfH, w, h, cardR).stroke({ color: P.dark ? 0x4A3D2E : 0xCBBFA8, width: 1.5 });
        holder.addChild(border);
      } else {
        const tint = UNO_TINTS[String(it.suit ?? '').toLowerCase()];
        const art = cardArt(it);
        if (tint !== undefined) {
          g.roundRect(-halfW, -halfH, w, h, cardR).fill({ color: tint }).stroke({ color: 0xFFFFFF, width: 1.5, alpha: 0.35 });
          holder.addChild(g);
          const label = String(it.glyph ?? it.name ?? '');
          if (label) {
            const t = new Text({ text: label.length > 6 ? label.slice(0, 6) : label, style: new TextStyle({ fill: 0xFFFFFF, fontSize: Math.max(9, Math.min(h * 0.26, w * 0.42)), fontWeight: '800', align: 'center', wordWrap: true, wordWrapWidth: w * 0.86, fontFamily: P.font }) });
            t.anchor.set(0.5); if (t.width > w * 0.86) t.scale.set((w * 0.86) / t.width); holder.addChild(t);
          }
        } else if (art) {
          g.roundRect(-halfW, -halfH, w, h, cardR).fill({ color: 0xFFFFFF }).stroke({ color: 0xCBBFA8, width: 1 });
          holder.addChild(g);
          if (void 0, texReady.has(art)) addSpriteNow(holder, texReady.get(art) as never, w, h, -halfW, -halfH, cardR);
          else { needsRedraw = true; void loadTex(art).then(() => { if (st.last) scheduleDraw(st); }); }
        } else {
          g.roundRect(-halfW, -halfH, w, h, cardR).fill({ color: P.surface }).stroke({ color: P.line, width: 1.2 });
          holder.addChild(g);
          const corner = it.suit ? `${it.rank ?? it.name} ${it.suit}` : (it.rank ?? it.name);
          const ccol = /[♥♦]|heart|diamond/i.test(String(it.suit ?? '')) ? 0xC8574B : P.text;
          if (corner) {
            const ct = new Text({ text: String(corner), style: new TextStyle({ fill: ccol, fontSize: Math.max(8, Math.min(h * 0.22, w * 0.32)), fontWeight: '800', fontFamily: P.font }) });
            ct.x = -halfW + w * 0.08; ct.y = -halfH + h * 0.06; holder.addChild(ct);
          }
          const label = String(it.glyph ?? it.name ?? it.rank ?? '');
          if (label) {
            const t = new Text({ text: label.length > 4 ? label.slice(0, 4) : label, style: new TextStyle({ fill: P.text, fontSize: Math.max(10, Math.min(h * 0.32, w * 0.55)), fontWeight: '800', align: 'center', wordWrap: true, wordWrapWidth: w * 0.86, fontFamily: P.font }) });
            t.anchor.set(0.5); t.y = h * 0.04; if (t.width > w * 0.86) t.scale.set((w * 0.86) / t.width); holder.addChild(t);
          }
          if (it.note) {
            const nt = new Text({ text: String(it.note), style: new TextStyle({ fill: P.dim, fontSize: Math.max(7, Math.min(h * 0.16, 12)), fontWeight: '700', fontFamily: P.font }) });
            nt.anchor.set(0.5, 1); nt.y = halfH - h * 0.05; holder.addChild(nt);
          }
        }
      }
      if (selected) { const h2 = new Graphics(); h2.roundRect(-halfW - 2, -halfH - 2, w + 4, h + 4, cardR + 2).stroke({ color: P.accent, width: 3 }); holder.addChild(h2); }
      if (targetable) { const h2 = new Graphics(); h2.roundRect(-halfW - 2, -halfH - 2, w + 4, h + 4, cardR + 2).stroke({ color: P.good, width: 2.5, alpha: 0.95 }); holder.addChild(h2); }
      if (selectable) { /* subtle affordance: soft outer glow */ const h2 = new Graphics(); h2.roundRect(-halfW - 1, -halfH - 1, w + 2, h + 2, cardR + 1).stroke({ color: P.accent, width: 1.5, alpha: 0.35 }); holder.addChild(h2); }
      container.addChild(holder);
      continue;
    }

    // other shapes (rect/roundRect/capsule/polygon) — themed chips
    {
      const g = new Graphics();
      g.roundRect(-halfW, -halfH + 1.5, w, h, r(0, 0, w, h, 8)).fill({ color: 0x000000, alpha: P.dark ? 0.25 : 0.07 });
      g.roundRect(-halfW, -halfH, w, h, r(0, 0, w, h, 8)).fill({ color: P.surface }).stroke({ color: P.line, width: 1 });
      holder.addChild(g);
      const label = String(it.glyph ?? it.name ?? '');
      if (label) { const t = new Text({ text: label.slice(0, 10), style: new TextStyle({ fill: P.text, fontSize: Math.max(9, Math.min(h * 0.34, 16)), fontWeight: '800', fontFamily: P.font }) }); t.anchor.set(0.5); holder.addChild(t); }
      if (selected) { const h2 = new Graphics(); h2.roundRect(-halfW - 2, -halfH - 2, w + 4, h + 4, 10).stroke({ color: P.accent, width: 3 }); holder.addChild(h2); }
      if (targetable) { const h2 = new Graphics(); h2.roundRect(-halfW - 2, -halfH - 2, w + 4, h + 4, 10).stroke({ color: P.good, width: 2.5, alpha: 0.95 }); holder.addChild(h2); }
      container.addChild(holder);
    }
  }
  // game over dim + banner is DOM overlay (readable text) — nothing here
  void mix; void requestAnimationFrame; void app;
}

function loadTex(url: string): Promise<unknown> {
  if (texReady.has(url)) return Promise.resolve(texReady.get(url));
  let p = texWaiting.get(url);
  if (!p) {
    p = Assets.load(url).then((tex) => { texReady.set(url, tex); texWaiting.delete(url); return tex; }).catch(() => { texWaiting.delete(url); return null; });
    texWaiting.set(url, p);
  }
  return p;
}
function addSpriteNow(holder: Container, tex: never, w: number, h: number, left: number, top: number, rad: number): void {
  const sp = new Sprite(tex);
  sp.width = w; sp.height = h; sp.x = left + w / 2; sp.y = top + h / 2; sp.anchor.set(0.5);
  holder.addChild(sp);
  const frame = new Graphics().roundRect(left, top, w, h, rad).stroke({ color: 0xCBBFA8, width: 1.2 });
  holder.addChild(frame);
}
