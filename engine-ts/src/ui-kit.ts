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
  alpha?: number; bold?: boolean; align?: 'left' | 'center' | 'right';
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
  begin() { this.cursor = 0; this.clicks = []; this.drawZ = 0; this.focusables = []; }

  /** End a UI pass: hide any pooled entities not used this frame. */
  end() {
    // keyboard focus navigation: Tab cycles focus through the widgets drawn this frame
    if (this.keyPressed('Tab') && this.focusables.length > 0) {
      const i = this.focused ? this.focusables.indexOf(this.focused) : -1;
      const next = this.focusables[(i + 1) % this.focusables.length];
      this.focused = next;
    }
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

  /** Monotonic draw order: each primitive called later draws on top, regardless of explicit z. */
  private zOf(base?: number): number { return this.zBase + (base ?? 0) * 0 + this.drawZ++; }

  /** Is a keyboard key pressed this frame (one-shot)? */
  private keyPressed(...names: string[]): boolean {
    for (const k of this.input.pressedKeys) if (names.includes(k)) return true;
    return false;
  }
  /** Programmatically focus a widget by id (keyboard nav / tests). */
  focus(id: string): void { this.focused = id; }
  /** The currently focused widget id (or undefined). */
  get focusedId(): string | undefined { return this.focused; }
  /** Ids of focusable widgets drawn this frame. */
  get focusOrder(): string[] { return this.focusables.slice(); }

  /** Register a focusable widget id (draw order) and whether it currently has keyboard focus. */
  private focusWidget(id: string): boolean {
    this.focusables.push(id);
    return this.focused === id;
  }
  // ---- primitives ----
  rect(x: number, y: number, w: number, h: number, o: PanelOpts = {}): Entity {
    const e = this.next();
    e.transform.pos.x = x + w / 2; e.transform.pos.y = y + h / 2;
    e.sprite = sprite({
      w, h, tint: o.fill ?? this.theme.panel, radius: o.radius ?? this.theme.radius,
      alpha: o.alpha ?? 1, z: this.zOf(),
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
      alpha: o.alpha ?? 1, z: this.zOf(), bold: o.bold, align: o.align,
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

  // ---- extended widgets ----

  /** Horizontal slider. Returns the (possibly changed) value. `step` snaps; pass 0 for continuous. */
  slider(x: number, y: number, w: number, h: number, value: number, o: {
    min?: number; max?: number; step?: number; z?: number; id?: string; fill?: number;
  } = {}): number {
    const min = o.min ?? 0, max = o.max ?? 1;
    const p = this.input.pointer;
    const over = p.x >= x - 6 && p.x <= x + w + 6 && p.y >= y - 6 && p.y <= y + h + 6;
    const id = o.id ?? `slider@${x},${y}`;
    const focused = this.focusWidget(id);
    // click focuses the slider
    if (over && p.down) { this.activeSlider = id; this.focused = id; }
    let v = value;
    if (this.activeSlider === id && p.pressed) {
      const t = Math.max(0, Math.min(1, (p.x - x) / w));
      v = min + t * (max - min);
      if (o.step && o.step > 0) v = Math.round(v / o.step) * o.step;
    }
    if (!p.pressed && this.activeSlider === id) this.activeSlider = undefined;
    // keyboard: Left/Right (or Down/Up) adjust by step when focused
    if (focused) {
      const stepK = o.step && o.step > 0 ? o.step : (max - min) / 20;
      if (this.keyPressed('ArrowRight', 'ArrowUp')) v = Math.min(max, v + stepK);
      else if (this.keyPressed('ArrowLeft', 'ArrowDown')) v = Math.max(min, v - stepK);
      if (o.step && o.step > 0 && (this.keyPressed('ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowDown'))) v = Math.round(v / o.step) * o.step;
      v = Math.max(min, Math.min(max, v));
    }
    const t = max <= min ? 0 : (v - min) / (max - min);
    // track
    this.rect(x, y + h / 2 - 3, w, 6, { fill: 0x0d1117, radius: 3, z: o.z });
    this.rect(x, y + h / 2 - 3, w * t, 6, { fill: o.fill ?? this.theme.primary, radius: 3, z: (o.z ?? 0) + 1 });
    // knob
    this.rect(x + w * t - 8, y + h / 2 - 8, 16, 16, { fill: 0xffffff, radius: 8, z: (o.z ?? 0) + 2 });
    if (over) this.clicks.push({ rect: { x: x - 6, y: y - 6, w: w + 12, h: h + 12 }, pressed: p.down });
    return v;
  }

  /** Checkbox. Toggles on click; returns the (possibly toggled) checked state. */
  checkbox(x: number, y: number, size: number, checked: boolean, label?: string, o: { z?: number; id?: string } = {}): boolean {
    const p = this.input.pointer;
    const w = label ? size + 8 + label.length * 8 : size;
    const over = p.x >= x && p.x <= x + w && p.y >= y && p.y <= y + size;
    const focused = this.focusWidget(o.id ?? `cb@${x},${y}`);
    if (over && p.down) this.focused = o.id ?? `cb@${x},${y}`;
    let v = checked;
    if ((over && p.down) || (focused && this.keyPressed(' ', 'Enter'))) v = !checked;
    this.rect(x, y, size, size, { fill: v ? this.theme.primary : 0x0d1117, radius: 5, z: o.z });
    if (v) this.rect(x + size * 0.22, y + size * 0.22, size * 0.56, size * 0.56, { fill: 0xffffff, radius: 3, z: (o.z ?? 0) + 1 });
    if (label) this.text(x + size + 8, y + size / 2, label, { size: 14, anchorX: 0, anchorY: 0.5, z: (o.z ?? 0) + 1 });
    if (over) this.clicks.push({ rect: { x, y, w, h: size }, pressed: p.down });
    return v;
  }

  /** Dropdown / select. Returns the current index (changed when an option is chosen). */
  dropdown(x: number, y: number, w: number, h: number, options: string[], index: number, o: { z?: number; id?: string } = {}): number {
    const id = o.id ?? `dd@${x},${y}`;
    const p = this.input.pointer;
    const focused = this.focusWidget(id);
    const open = this.openDropdown === id;
    const over = p.x >= x && p.x <= x + w && p.y >= y && p.y <= y + h;
    let sel = index;
    if (over && p.down) {
      this.openDropdown = open ? undefined : id;
      this.focused = id;
      this.clicks.push({ rect: { x, y, w, h }, pressed: true });
      return sel;
    }
    // keyboard: Enter/Space toggles open; Up/Down changes the selection (even when closed)
    if (focused) {
      if (this.keyPressed('Enter', ' ')) { this.openDropdown = open ? undefined : id; }
      else if (this.keyPressed('ArrowDown', 'ArrowRight')) { sel = (index + 1) % options.length; }
      else if (this.keyPressed('ArrowUp', 'ArrowLeft')) { sel = (index - 1 + options.length) % options.length; }
    }
    // header
    this.rect(x, y, w, h, { fill: 0x1a212b, radius: 6, z: o.z });
    this.text(x + 10, y + h / 2, options[index] ?? '', { size: 14, anchorX: 0, anchorY: 0.5, z: (o.z ?? 0) + 1 });
    this.text(x + w - 16, y + h / 2, open ? '▲' : '▼', { size: 11, anchorX: 0.5, anchorY: 0.5, z: (o.z ?? 0) + 1, color: this.theme.textDim });
    if (over) this.clicks.push({ rect: { x, y, w, h }, pressed: p.down });
    // list
    if (open) {
      let oy = y + h + 2;
      for (let i = 0; i < options.length; i++) {
        const rowOver = p.x >= x && p.x <= x + w && p.y >= oy && p.y <= oy + h;
        this.rect(x, oy, w, h, { fill: i === index ? this.theme.primary : (rowOver ? 0x2a3644 : 0x1a212b), radius: 4, z: (o.z ?? 0) + 2 });
        this.text(x + 10, oy + h / 2, options[i]!, { size: 14, anchorX: 0, anchorY: 0.5, z: (o.z ?? 0) + 3 });
        if (rowOver && p.down) { sel = i; this.openDropdown = undefined; }
        this.clicks.push({ rect: { x, y: oy, w, h }, pressed: rowOver && p.down });
        oy += h + 2;
      }
    }
    return sel;
  }

  /**
   * Text input via a DOM <input> overlay positioned over the canvas. Reliable for IME/CJK/paste.
   * Returns the current string. Focus is managed automatically; call every frame with the same rect.
   */
  textInput(x: number, y: number, w: number, h: number, value: string, o: { z?: number; id?: string; placeholder?: string; maxLen?: number; ariaLabel?: string } = {}): string {
    const id = o.id ?? `ti@${x},${y}`;
    const p = this.input.pointer;
    const over = p.x >= x && p.x <= x + w && p.y >= y && p.y <= y + h;
    // ensure the DOM input exists
    let dom = this.domInputs.get(id);
    if (!dom) {
      const el = document.createElement('input');
      el.type = 'text';
      // accessibility: a real, labelled form control (focusable + screen-reader announced)
      el.setAttribute('role', 'textbox');
      el.setAttribute('aria-label', o.ariaLabel ?? 'text input');
      el.style.position = 'absolute';
      el.style.boxSizing = 'border-box';
      el.style.border = '1px solid #2b3644';
      el.style.borderRadius = '6px';
      el.style.background = '#0d1117';
      el.style.color = '#e6edf3';
      el.style.font = '14px "DejaVu Sans", system-ui, sans-serif';
      el.style.padding = '0 8px';
      el.style.outline = 'none';
      el.style.zIndex = '10';
      document.body.appendChild(el);
      el.addEventListener('input', () => { this.domValues.set(id, el.value.slice(0, o.maxLen ?? 200)); });
      el.value = value; // seed the DOM with the initial value
      this.domInputs.set(id, el);
      this.domValues.set(id, value);
      dom = el;
    }
    const el = dom!;
    if (o.placeholder !== undefined) el.placeholder = o.placeholder;
    if (o.ariaLabel !== undefined) el.setAttribute('aria-label', o.ariaLabel);
    // controlled value: if the caller's value differs from what the DOM holds (e.g. a different
    // entity is selected) and the field isn't focused, refresh the DOM to match.
    if (document.activeElement !== el) {
      const domVal = this.domValues.get(id) ?? '';
      if (value !== domVal) { el.value = value; this.domValues.set(id, value); }
    }
    // position over the canvas (account for scale + offset via canvas rect)
    this.positionDomInput(el, x, y, w, h);
    // sync focus from clicks
    if (over && p.down) el.focus();
    // draw a backing rect (mostly hidden behind the DOM input)
    this.rect(x, y, w, h, { fill: 0x0d1117, radius: 6, z: o.z });
    const cur = (document.activeElement === el) ? el.value : (this.domValues.get(id) ?? value);
    return cur;
  }

  /** Destroy a text input created by textInput when you no longer need it (e.g. panel closed). */
  disposeTextInput(id: string) {
    const el = this.domInputs.get(id);
    if (el) { el.remove(); this.domInputs.delete(id); this.domValues.delete(id); }
  }
  /** Remove ALL DOM inputs (call on teardown). */
  disposeAllInputs() { for (const el of this.domInputs.values()) el.remove(); this.domInputs.clear(); this.domValues.clear(); }

  private domInputs = new Map<string, HTMLInputElement>();
  private domValues = new Map<string, string>();
  private drawZ = 0;
  private activeSlider: string | undefined;
  /** ids of focusable widgets seen this frame (in draw order) */
  private focusables: string[] = [];
  /** currently focused widget id (keyboard nav) */
  private focused: string | undefined;
  /** pending focus change requested by Tab this frame (applied at end()) */
  private nextFocus: string | undefined | false = false;
  private openDropdown: string | undefined;

  private positionDomInput(el: HTMLInputElement, x: number, y: number, w: number, h: number) {
    const canvas = this.input.canvasEl;
    if (!canvas) { el.style.display = 'none'; return; }
    const r = canvas.getBoundingClientRect();
    const sx = r.width / (canvas.width || 1);
    const sy = r.height / (canvas.height || 1);
    el.style.display = 'block';
    el.style.left = `${r.left + x * sx}px`;
    el.style.top = `${r.top + y * sy}px`;
    el.style.width = `${w * sx}px`;
    el.style.height = `${h * sy}px`;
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
