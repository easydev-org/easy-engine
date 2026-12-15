// Immediate-mode UI widgets on top of the engine. Each frame you call these; they spawn/hide pooled
// entities in the world and return interaction results (e.g. button click). No retained widget
// objects, no state to manage — the world is the only state.
import type { World, Entity } from './ecs.js';
import { sprite, text } from './ecs.js';
import type { Input } from './input.js';
import { Ease } from './types.js';

export interface Theme {
  bg: number; panel: number; border: number;
  text: number; textDim: number;
  primary: number; primaryHi: number;
  danger: number; good: number;
  radius: number;
}

export const DefaultTheme: Theme = {
  bg: 0x11151c, panel: 0x1a212b, border: 0x2b3644,
  text: 0xe6edf3, textDim: 0x8b98a8,
  primary: 0x1f6feb, primaryHi: 0x3b8bff,
  danger: 0xff5c5c, good: 0x4ac26b,
  radius: 8,
};

export interface TextOpts {
  size?: number; color?: number; z?: number; anchorX?: number; anchorY?: number;
  alpha?: number; bold?: boolean;
}

export interface PanelOpts {
  fill?: number; border?: number; radius?: number; alpha?: number; z?: number; strokeW?: number;
}

export interface ButtonOpts {
  z?: number; radius?: number; size?: number; enabled?: boolean;
  fill?: number; fillHi?: number; textColor?: number;
}

type Click = { rect: { x: number; y: number; w: number; h: number }; pressed: boolean };

export class Ui {
  private world: World;
  private input: Input;
  private theme: Theme;
  private pool: Entity[] = [];
  private cursor = 0;
  private zBase: number;
  /** transient hit regions registered this frame (for click routing when not using world hit-test) */
  private clicks: Click[] = [];

  constructor(world: World, input: Input, theme: Theme = DefaultTheme, zBase = 1000) {
    this.world = world;
    this.input = input;
    this.theme = theme;
    this.zBase = zBase;
  }

  get themeRef() { return this.theme; }

  /** Begin a UI pass: reset the pool cursor. Call once per frame before widgets. */
  begin() { this.cursor = 0; this.clicks = []; }

  /** End a UI pass: hide any pooled entities not used this frame. */
  end() {
    for (let i = this.cursor; i < this.pool.length; i++) {
      const e = this.pool[i]!;
      if (e.sprite) { e.sprite.w = 0; e.sprite.h = 0; }
      if (e.text) e.text.content = '';
    }
  }

  /** Tag on every entity this Ui owns, so games can exclude UI from world picking/serialization. */
  static readonly TAG = 'ui';

  private next(): Entity {
    let e = this.pool[this.cursor];
    if (!e) { e = this.world.spawn({ tags: [Ui.TAG] }); this.pool.push(e); }
    e.tags.add(Ui.TAG);
    e.alive = true;
    e.transform.pos.x = 0; e.transform.pos.y = 0; e.transform.rot = 0;
    this.cursor++;
    return e;
  }

  // ---- primitives ----
  rect(x: number, y: number, w: number, h: number, o: PanelOpts = {}): Entity {
    const e = this.next();
    e.transform.pos.x = x + w / 2; e.transform.pos.y = y + h / 2;
    e.sprite = sprite({
      w, h, tint: o.fill ?? this.theme.panel, radius: o.radius ?? this.theme.radius,
      alpha: o.alpha ?? 1, z: (o.z ?? 0) + this.zBase,
    });
    e.text = undefined;
    return e;
  }

  /** Rounded panel with a subtle border (drawn as two stacked rects). */
  panel(x: number, y: number, w: number, h: number, o: PanelOpts = {}): void {
    this.rect(x, y, w, h, { fill: o.border ?? this.theme.border, radius: (o.radius ?? this.theme.radius) + 1, alpha: o.alpha, z: (o.z ?? 0) + this.zBase });
    this.rect(x + 1, y + 1, w - 2, h - 2, { fill: o.fill ?? this.theme.panel, radius: o.radius ?? this.theme.radius, alpha: o.alpha, z: (o.z ?? 0) + this.zBase + 1 });
  }

  text(x: number, y: number, str: string, o: TextOpts = {}): Entity {
    const e = this.next();
    e.transform.pos.x = x; e.transform.pos.y = y;
    e.sprite = sprite({ w: 0, h: 0, z: (o.z ?? 0) + this.zBase });
    e.text = text(str, {
      size: o.size ?? 14, color: o.color ?? this.theme.text,
      anchorX: o.anchorX ?? 0, anchorY: o.anchorY ?? 0.5,
      alpha: o.alpha ?? 1, z: (o.z ?? 0) + this.zBase + 2, bold: o.bold,
    });
    return e;
  }

  // ---- widgets ----
  /** A button; returns true on the frame it is clicked (press inside). */
  button(x: number, y: number, w: number, h: number, label: string, o: ButtonOpts = {}): boolean {
    const enabled = o.enabled !== false;
    const p = this.input.pointer;
    const hover = enabled && p.x >= x && p.x <= x + w && p.y >= y && p.y <= y + h;
    const fill = !enabled ? 0x2a3340 : (o.fill ?? (hover ? (o.fillHi ?? this.theme.primaryHi) : this.theme.primary));
    const rad = o.radius ?? this.theme.radius;
    this.rect(x, y, w, h, { fill, radius: rad, z: o.z });
    // label
    this.text(x + w / 2, y + h / 2, label, {
      size: o.size ?? 15, color: o.textColor ?? (enabled ? 0xffffff : this.theme.textDim),
      anchorX: 0.5, anchorY: 0.5, z: (o.z ?? 0) + 1,
    });
    const clicked = enabled && hover && p.down;
    if (hover) this.clicks.push({ rect: { x, y, w, h }, pressed: clicked });
    return clicked;
  }

  /** Horizontal bar (e.g. HP / progress). value in [0,max]; animated fill eased over frames. */
  bar(x: number, y: number, w: number, h: number, value: number, max: number, o: { fill?: number; z?: number; bg?: number } = {}): void {
    const t = max <= 0 ? 0 : Math.max(0, Math.min(1, value / max));
    const r = Math.min(h / 2, 8);
    this.rect(x, y, w, h, { fill: o.bg ?? 0x0d1117, radius: r, z: o.z });
    if (t > 0) this.rect(x, y, w * t, h, { fill: o.fill ?? this.theme.good, radius: r, z: (o.z ?? 0) + 1 });
  }

  /** HP bar with a numeric label centred. */
  hpBar(x: number, y: number, w: number, h: number, hp: number, max: number, o: { color?: number; z?: number; label?: boolean } = {}): void {
    const col = o.color ?? (hp / Math.max(1, max) > 0.5 ? this.theme.good : hp / Math.max(1, max) > 0.25 ? 0xd8a230 : this.theme.danger);
    this.bar(x, y, w, h, hp, max, { fill: col, z: o.z });
    if (o.label !== false) this.text(x + w / 2, y + h / 2, `${Math.max(0, hp)}/${max}`, { size: Math.min(h - 4, 13), anchorX: 0.5, anchorY: 0.5, z: (o.z ?? 0) + 2, color: 0xffffff });
  }

  /** A toast banner at the top; alpha fades. Call each frame with remaining life. */
  toast(msg: string, life: number, w = 300, o: { y?: number; color?: number; z?: number } = {}): void {
    const a = life <= 0 ? 0 : Math.min(1, life * 2);
    const x = (this.screenW - w) / 2;
    this.panel(x, o.y ?? 16, w, 34, { fill: 0x0d1117, border: o.color ?? this.theme.primary, alpha: a, z: o.z });
    this.text(this.screenW / 2, (o.y ?? 16) + 17, msg, { size: 14, anchorX: 0.5, anchorY: 0.5, z: (o.z ?? 0) + 1, alpha: a });
  }

  /** Modal dialog with a title, body and a row of buttons. Returns the clicked button label, if any. */
  modal(o: { title: string; body?: string; buttons: string[]; w?: number; h?: number; z?: number }): string | undefined {
    const w = o.w ?? 360, h = o.h ?? 180;
    const x = (this.screenW - w) / 2, y = (this.screenH - h) / 2;
    const z = o.z ?? 2000;
    // dim backdrop
    this.rect(0, 0, this.screenW, this.screenH, { fill: 0x000000, radius: 0, alpha: 0.6, z });
    this.panel(x, y, w, h, { z: z + 1 });
    this.text(x + w / 2, y + 34, o.title, { size: 22, bold: true, anchorX: 0.5, anchorY: 0.5, z: z + 2 });
    if (o.body) this.text(x + 16, y + 68, o.body, { size: 14, color: this.theme.textDim, anchorX: 0, anchorY: 0, z: z + 2 });
    const bw = Math.min(140, (w - 24) / o.buttons.length - 8);
    const total = o.buttons.length * bw + (o.buttons.length - 1) * 10;
    let bx = x + (w - total) / 2;
    let result: string | undefined;
    for (const label of o.buttons) {
      if (this.button(bx, y + h - 56, bw, 38, label, { z: z + 2 })) result = label;
      bx += bw + 10;
    }
    return result;
  }

  /** Screen size (must be set by the game so banners can centre). */
  screenW = 640;
  screenH = 480;
  setScreen(w: number, h: number) { this.screenW = w; this.screenH = h; }

  /** Any registered UI click this frame? Lets a game suppress world input while the UI is hit. */
  get uiConsumedPress(): boolean { return this.clicks.some(c => c.pressed); }
  /** Is the pointer over any UI region this frame? */
  poiOverUi(x: number, y: number): boolean {
    return this.clicks.some(c => x >= c.rect.x && x <= c.rect.x + c.rect.w && y >= c.rect.y && y <= c.rect.y + c.rect.h);
  }
}

// re-export for convenience
export { Ease };
