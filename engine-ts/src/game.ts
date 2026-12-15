// Game lifecycle: owns the Pixi app, world, renderer, input and tweens; runs a fixed update loop
// and syncs the renderer. A game provides `update(dt)` and optionally `draw`/`onStart`.
import { Application } from 'pixi.js';
import { World, type Entity } from './ecs.js';
import { Renderer } from './render.js';
import { Input } from './input.js';
import { Tweens } from './tween.js';
import { runStepLoop, fitScale } from './logic.js';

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
  readonly app: Application;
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

  private constructor(app: Application, cfg: GameConfig) {
    this.app = app;
    this.fixedStep = cfg.fixedStep ?? 1 / 60;
    this.renderer = new Renderer(app);
  }

  static async create(cfg: GameConfig): Promise<Game> {
    const app = new Application();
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

  /** Fit the mounted stage (an element wrapping the canvas) to the viewport, preserving aspect ratio.
   * Returns the applied scale. Call on resize; `Game.watchResize` wires this to window resize. */
  fitStage(stage: HTMLElement, innerW = window.innerWidth, innerH = window.innerHeight): number {
    const k = fitScale(innerW, innerH, this.app.renderer.width, this.app.renderer.height);
    stage.style.transform = `scale(${k})`;
    return k;
  }

  /** Convenience: fit now and on window resize / orientation change. Returns an unsubscribe fn. */
  watchResize(stage: HTMLElement): () => void {
    const apply = () => this.fitStage(stage);
    apply();
    addEventListener('resize', apply);
    addEventListener('orientationchange', apply);
    return () => { removeEventListener('resize', apply); removeEventListener('orientationchange', apply); };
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
    const res = runStepLoop(this.acc, dt, this.fixedStep, {
      step: (step) => {
        this.hooks!.update(step);
        this.tweens.update(step);
        this.renderer.advance(this.world, step);
        this.input.endFrame();
      },
      after: () => this.renderer.sync(this.world),
    });
    this.acc = res.acc;
    if (res.errors) {
      const before = this.errorCount;
      this.errorCount += res.errors;
      if (before < 5) console.error(`[engine-ts] ${res.errors} error(s) isolated in the frame loop`);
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
