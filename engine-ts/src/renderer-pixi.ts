// PixiJS renderer backend (B) — draws the SAME solved table that layout.ts produces, as a WebGL/Canvas
// canvas behind the DOM interactive layer. Both backends coexist:
//   · DOM renderer (renderer.ts)            — default; draws items as divs, handles selection/targeting.
//   · Pixi backend (this file, opt-in)      — draws grid/pieces/cards on a Pixi canvas; the DOM items
//     become transparent hit-areas, so clicks, target picking, the arrow and the floating menu are
//     identical. Enabled with `?renderer=pixi` or localStorage `easy-engine:renderer=pixi`.
// The solved layout is pure data, so the backend swap never touches rules, server, wasm or layout DSL.
import { Application, Container, Graphics, Sprite, Text, TextStyle, Assets } from 'pixi.js';
import type { GameView } from './cardengine/games/module.js';
import { setPixiBackend } from './renderer.js';
import { solveTable, type SolvedTable, type SolvedItem } from './layout.js';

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
  void suit; return word ? `./cards/${word}_of_${suitWord}.png` : null;
}
const TINTS: Record<string, number> = { red: 0xb3261e, yellow: 0xb08a00, green: 0x1e7a34, blue: 0x1b4dd8, wild: 0x333333 };
const texCache = new Map<string, Promise<unknown>>();

interface Stage { app: Application; container: Container; canvas: HTMLCanvasElement; w: number; h: number; last?: SolvedTable }
const stages = new WeakMap<HTMLElement, Stage>();

/** Draw solved items onto the Pixi canvas bound to `stageEl` (creates it on first call). */
function drawPixi(stageEl: HTMLElement, solved: SolvedTable): void {
  let st = stages.get(stageEl);
  if (!st) {
    const canvas = document.createElement('canvas');
    canvas.className = 'pixi-layer';
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:0;';
    stageEl.insertBefore(canvas, stageEl.firstChild);
    const app = new Application();
    const container = new Container();
    st = { app, container, canvas, w: 0, h: 0, last: solved };
    stages.set(stageEl, st);
    const stageLocal = st;
    void app.init({ canvas, backgroundAlpha: 0, antialias: true, resolution: Math.min(2, window.devicePixelRatio || 1), autoDensity: true, width: Math.max(1, Math.round(stageEl.clientWidth || 800)), height: Math.max(1, Math.round(stageEl.clientHeight || 450)) }).then(() => {
      app.stage.addChild(container);
      stageEl.classList.add('pixi-live');
      if (stageLocal.last) paint(stageLocal, stageLocal.last);
    }).catch(() => { canvas.remove(); stageEl.classList.add('pixi-failed'); });
    st.last = solved;
    return;
  }
  st.last = solved;
  if (stageEl.classList.contains('pixi-live')) paint(st, solved);
}

function paint(st: Stage, solved: SolvedTable): void {
  const { app, container, canvas } = st;
  const rc = canvas.getBoundingClientRect();
  const W = Math.max(1, Math.round(rc.width || 800)); const H = Math.max(1, Math.round(rc.height || 450));
  if (st.w !== W || st.h !== H) { st.w = W; st.h = H; app.renderer.resize(W, H); }
  container.removeChildren().forEach((c) => c.destroy({ children: true }));

  // 1) static grid lines / dots
  const grid = new Graphics();
  for (const gd of solved.grids ?? []) {
    if (gd.kind === 'line') grid.moveTo(gd.x1 * W, gd.y1 * H).lineTo(gd.x2 * W, gd.y2 * H).stroke({ color: 0x8b98a8, width: 1, alpha: 0.5 });
    else grid.circle(gd.x1 * W, gd.y1 * H, 2).fill({ color: 0x8b98a8, alpha: 0.65 });
  }
  container.addChild(grid);

  // 2) items: plates stay in DOM (text/HUD); everything else drawn here
  for (const it of solved.items) {
    if (it.kind === 'plate' || it.kind === 'cell') continue;
    const x = it.x * W, y = it.y * H, w = it.w * W, h = it.h * H;
    const holder = new Container();
    holder.x = x + w / 2; holder.y = y + h / 2;
    if (it.rotate) holder.angle = it.rotate;
    const halfW = w / 2, halfH = h / 2;
    if (it.shape === 'circle') {
      const g = new Graphics();
      const fill = it.color === 'black' ? 0x111418 : it.color === 'white' ? 0xf4f4f2 : 0x1b2430;
      const stroke = it.color === 'black' ? 0x8b98a8 : 0xcbbfa8;
      g.circle(0, 0, Math.min(halfW, halfH)).fill({ color: fill, alpha: 1 }).stroke({ color: stroke, width: 1.5 });
      holder.addChild(g);
      const label = String(it.glyph ?? it.name ?? '');
      if (label) {
        const t = new Text({ text: label.length > 2 ? label.slice(0, 2) : label, style: new TextStyle({ fill: it.color === 'white' ? 0x111418 : it.color === 'black' ? 0xf4f4f2 : 0xe6edf3, fontSize: Math.max(8, Math.min(w, h) * 0.62), fontWeight: '700' }) });
        t.anchor.set(0.5); holder.addChild(t);
      }
    } else if (it.kind === 'card') {
      const tint = TINTS[String(it.suit ?? '').toLowerCase()];
      const art = it.faceDown ? null : cardArt(it);
      const g = new Graphics();
      g.roundRect(-halfW, -halfH, w, h, 6);
      if (it.faceDown) g.fill({ color: 0x18222e, alpha: 1 }).stroke({ color: 0xcbbfa8, width: 1 });
      else if (tint !== undefined) g.fill({ color: tint, alpha: 1 }).stroke({ color: 0xffffff, width: 1, alpha: 0.35 });
      else g.fill({ color: art ? 0xffffff : 0x1b2430, alpha: art ? 0.04 : 1 }).stroke({ color: 0xcbbfa8, width: 1 });
      holder.addChild(g);
      if (!it.faceDown) {
        if (art) void loadSprite(holder, art, w, h); // texture fills the card face
        else {
          const label = String(it.glyph ?? it.name ?? '');
          if (label) {
            const t = new Text({ text: label.length > 4 ? label.slice(0, 4) : label, style: new TextStyle({ fill: it.note && tint === undefined ? 0xe6edf3 : 0xffffff, fontSize: Math.max(9, Math.min(h * 0.34, w * 0.9)), fontWeight: '700', align: 'center', wordWrap: true, wordWrapWidth: w * 0.92 }) });
            t.anchor.set(0.5); holder.addChild(t);
          }
        }
      }
      holder.addChild(g);
    } else {
      const g = new Graphics();
      g.roundRect(-halfW, -halfH, w, h, 6).fill({ color: 0x18222e, alpha: 1 }).stroke({ color: 0x4a5867, width: 1 });
      holder.addChild(g);
      const label = String(it.glyph ?? it.name ?? '');
      if (label) { const t = new Text({ text: label.slice(0, 10), style: new TextStyle({ fill: 0xe6edf3, fontSize: Math.max(9, Math.min(h * 0.34, 18)), fontWeight: '700' }) }); t.anchor.set(0.5); holder.addChild(t); }
    }
    container.addChild(holder);
  }
}

async function loadSprite(holder: Container, url: string, w: number, h: number): Promise<void> {
  try {
    let p = texCache.get(url);
    if (!p) { p = Assets.load(url); texCache.set(url, p); }
    const tex = await p as never;
    const sp = new Sprite(tex);
    sp.width = w; sp.height = h; sp.anchor.set(0.5);
    holder.addChildAt(sp, 0);
  } catch { /* keep placeholder face */ }
}

/** Enable the Pixi backend for the generic renderer. */
export function enablePixi(): void {
  setPixiBackend(drawPixi);
}

// auto-enable when loaded directly as the renderer-pixi entry
enablePixi();
