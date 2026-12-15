// Pointer + keyboard input. Pointer tracks world-space position, press/release edges and a drag
// (press -> move -> release), plus which world-space hit-test wins. Designed for card-game drag.

export interface PointerState {
  /** world-space position */
  x: number;
  y: number;
  /** true only on the frame the button went down */
  down: boolean;
  /** true only on the frame the button was released */
  up: boolean;
  /** true while held */
  pressed: boolean;
  /** world position where the press started */
  startX: number;
  startY: number;
  /** did the pointer move beyond a slop threshold since press? */
  dragging: boolean;
}

export type HitTest = (worldX: number, worldY: number) => unknown | undefined;

import { KeyBindings } from './bindings.js';

const DRAG_SLOP = 8;

export class Input {
  readonly pointer: PointerState = {
    x: 0, y: 0, down: false, up: false, pressed: false,
    startX: 0, startY: 0, dragging: false,
  };
  /** resolved action names currently held (remappable via `bindings`) */
  readonly keys = new Set<string>();
  /** keys pressed THIS frame (one-shot edges for widget keyboard nav); cleared in endFrame() */
  readonly pressedKeys: string[] = [];
  /** remappable key->action table (games can replace/remap) */
  readonly bindings = new KeyBindings();
  /** the canvas this input is attached to (for DOM overlays like text inputs) */
  canvasEl: HTMLCanvasElement | undefined;

  /** what the last press hit (result of hitTest), and what a drag currently targets */
  pressedTarget: unknown = undefined;
  currentTarget: unknown = undefined;

  private hitTest: HitTest | undefined;
  private screenToWorld: (sx: number, sy: number) => { x: number; y: number } = (sx, sy) => ({ x: sx, y: sy });

  /** Provide a function that maps canvas pixel coords to world coords (camera/scale). */
  setWorldMapper(fn: (sx: number, sy: number) => { x: number; y: number }) { this.screenToWorld = fn; }
  setHitTest(fn: HitTest | undefined) { this.hitTest = fn; }

  attach(canvas: HTMLCanvasElement) {
    this.canvasEl = canvas;
    const map = (ev: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      const sx = (ev.clientX - r.left) * (canvas.width / r.width);
      const sy = (ev.clientY - r.top) * (canvas.height / r.height);
      return this.screenToWorld(sx, sy);
    };
    canvas.addEventListener('pointerdown', (ev) => {
      const { x, y } = map(ev);
      const p = this.pointer;
      p.x = x; p.y = y; p.startX = x; p.startY = y;
      p.down = true; p.pressed = true; p.dragging = false;
      this.pressedTarget = this.hitTest?.(x, y);
      this.currentTarget = this.pressedTarget;
      // capture is optional and can throw for synthetic/expired pointer ids; never let that break input
      try { canvas.setPointerCapture?.(ev.pointerId); } catch { /* ignore */ }
    });
    canvas.addEventListener('pointermove', (ev) => {
      const { x, y } = map(ev);
      const p = this.pointer;
      p.x = x; p.y = y;
      if (p.pressed) {
        if (Math.hypot(x - p.startX, y - p.startY) > DRAG_SLOP) p.dragging = true;
        this.currentTarget = this.hitTest?.(x, y);
      }
    });
    const release = (ev: PointerEvent) => {
      const { x, y } = map(ev);
      const p = this.pointer;
      p.x = x; p.y = y; p.up = true; p.pressed = false;
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);

    addEventListener('keydown', (e) => {
      this.pressedKeys.push(e.key);
      const action = this.bindings.actionFor(e.key);
      if (action) { this.keys.add(action); e.preventDefault(); }
    });
    addEventListener('keyup', (e) => {
      const action = this.bindings.actionFor(e.key);
      if (action) { this.keys.delete(action); e.preventDefault(); }
    });
  }

  /** Query a named action (remapped via `bindings`). */
  action(name: string): boolean { return this.keys.has(name); }

  /** Remap an action to a single key at runtime (and persist-friendly via bindings.toJSON()). */
  rebind(action: string, keys: string[]): void { this.bindings.setKeys(action, keys); }

  /** Call at the END of each frame to clear one-shot edges. */
  endFrame() {
    const p = this.pointer;
    p.down = false; p.up = false;
    if (!p.pressed) p.dragging = false;
    this.pressedKeys.length = 0;
  }

  key(name: string): boolean { return this.keys.has(name); }
}
