// Game lifecycle: owns the Pixi app, world, renderer, input and tweens; runs a fixed update loop
// and syncs the renderer. A game provides `update(dt)` and optionally `draw`/`onStart`.
import * as PIXI from 'pixi.js';
import { World, type Entity } from './ecs.js';
import { Renderer } from './render.js';
import { Input } from './input.js';
import { Tweens } from './tween.js';

export interface GameHooks {
  /** called once after the world/renderer exist */
  onStart?: () => void;
  /** update logic (input already fresh, tweens ticked after) */
  update: (dt: number) => void;
  /** optional hit-test hook for pointer targeting: return the entity under (wx,wy) */
  hitTest?: (wx: number, wy: number) => Entity | undefined;
}

export interface GameConfig {
  width: number;
  height: number;
  background?: number | string;
  antialias?: boolean;
  /** fixed timestep for update (default 1/60) */
  fixedStep?: number;
}

export class Game {
  readonly app: PIXI.Application;
  readonly world = new World();
  readonly renderer: Renderer;
  readonly input = new Input();
  readonly tweens = new Tweens();
  private hooks: GameHooks | undefined;
  private acc = 0;
  private last = 0;
  private started = false;
  private readonly fixedStep: number;
  /** number of update/render errors caught (for debugging; capped logging) */
  errorCount = 0;

  private constructor(app: PIXI.Application, cfg: GameConfig) {
    this.app = app;
    this.fixedStep = cfg.fixedStep ?? 1 / 60;
    this.renderer = new Renderer(app);
  }

  static async create(cfg: GameConfig): Promise<Game> {
    const app = new PIXI.Application();
    await app.init({
      width: cfg.width, height: cfg.height,
      background: cfg.background ?? '#0b0e11',
      antialias: cfg.antialias ?? true,
    });
    return new Game(app, cfg);
  }

  mount(parent: HTMLElement) {
    parent.appendChild(this.app.canvas);
  }

  start(hooks: GameHooks) {
    this.hooks = hooks;
    this.input.attach(this.app.canvas);
    if (hooks.hitTest) this.input.setHitTest((x, y) => hooks.hitTest!(x, y));
    hooks.onStart?.();
    this.started = true;
    this.last = 0;
    this.app.ticker.add((ticker) => this.tick(ticker.deltaMS / 1000));
  }

  private tick(dt: number) {
    if (!this.started || !this.hooks) return;
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= this.fixedStep) {
      try {
        this.hooks.update(this.fixedStep);
        this.tweens.update(this.fixedStep);
        this.renderer.advance(this.world, this.fixedStep);
      } catch (err) {
        // one bad frame must not kill the whole loop (and freeze rendering forever)
        this.errorCount++;
        if (this.errorCount <= 5) console.error('[engine-ts] update error:', err);
      }
      this.input.endFrame();
      this.acc -= this.fixedStep;
    }
    try {
      this.renderer.sync(this.world);
    } catch (err) {
      this.errorCount++;
      if (this.errorCount <= 5) console.error('[engine-ts] render error:', err);
    }
  }

  /** Simple hit-test helper: topmost entity whose sprite/text bounds contain the point. */
  hitTestPoint(wx: number, wy: number): Entity | undefined {
    let best: Entity | undefined;
    let bestZ = -Infinity;
    for (const e of this.world.iterate()) {
      const pos = this.world.worldPos(e);
      let halfW = 0, halfH = 0;
      if (e.sprite) { halfW = e.sprite.w / 2; halfH = e.sprite.h / 2; }
      else if (e.text) { halfW = 30; halfH = e.text.size; }
      else continue;
      if (wx >= pos.x - halfW && wx <= pos.x + halfW && wy >= pos.y - halfH && wy <= pos.y + halfH) {
        const z = e.text ? e.text.z : (e.sprite?.z ?? 0);
        if (z >= bestZ) { bestZ = z; best = e; }
      }
    }
    return best;
  }
}
