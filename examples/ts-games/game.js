// Game lifecycle: owns the Pixi app, world, renderer, input and tweens; runs a fixed update loop
// and syncs the renderer. A game provides `update(dt)` and optionally `draw`/`onStart`.
import { Application } from 'pixi.js';
import { World } from './ecs.js';
import { Renderer } from './render.js';
import { Input } from './input.js';
import { Tweens } from './tween.js';
import { runStepLoop, fitScale } from './logic.js';
export class Game {
    app;
    world = new World();
    renderer;
    input = new Input();
    tweens = new Tweens();
    hooks;
    acc = 0;
    last = 0;
    started = false;
    fixedStep;
    /** number of update/render errors caught (for debugging; capped logging) */
    errorCount = 0;
    constructor(app, cfg) {
        this.app = app;
        this.fixedStep = cfg.fixedStep ?? 1 / 60;
        this.renderer = new Renderer(app);
    }
    static async create(cfg) {
        const app = new Application();
        await app.init({
            width: cfg.width, height: cfg.height,
            background: cfg.background ?? '#0b0e11',
            antialias: cfg.antialias ?? true,
        });
        return new Game(app, cfg);
    }
    mount(parent) {
        parent.appendChild(this.app.canvas);
    }
    /** Fit the mounted stage (an element wrapping the canvas) to the viewport, preserving aspect ratio.
     * Returns the applied scale. Call on resize; `Game.watchResize` wires this to window resize. */
    fitStage(stage, innerW = window.innerWidth, innerH = window.innerHeight) {
        const k = fitScale(innerW, innerH, this.app.renderer.width, this.app.renderer.height);
        stage.style.transform = `scale(${k})`;
        return k;
    }
    /** Convenience: fit now and on window resize / orientation change. Returns an unsubscribe fn. */
    watchResize(stage) {
        const apply = () => this.fitStage(stage);
        apply();
        addEventListener('resize', apply);
        addEventListener('orientationchange', apply);
        return () => { removeEventListener('resize', apply); removeEventListener('orientationchange', apply); };
    }
    start(hooks) {
        this.hooks = hooks;
        this.input.attach(this.app.canvas);
        if (hooks.hitTest)
            this.input.setHitTest((x, y) => hooks.hitTest(x, y));
        hooks.onStart?.();
        this.started = true;
        this.last = 0;
        this.app.ticker.add((ticker) => this.tick(ticker.deltaMS / 1000));
    }
    tick(dt) {
        if (!this.started || !this.hooks)
            return;
        const res = runStepLoop(this.acc, dt, this.fixedStep, {
            step: (step) => {
                this.hooks.update(step);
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
            if (before < 5)
                console.error(`[engine-ts] ${res.errors} error(s) isolated in the frame loop`);
        }
    }
    /** Simple hit-test helper: topmost entity whose sprite/text bounds contain the point. */
    hitTestPoint(wx, wy) {
        let best;
        let bestZ = -Infinity;
        for (const e of this.world.iterate()) {
            const pos = this.world.worldPos(e);
            let halfW = 0, halfH = 0;
            if (e.sprite) {
                halfW = e.sprite.w / 2;
                halfH = e.sprite.h / 2;
            }
            else if (e.text) {
                halfW = 30;
                halfH = e.text.size;
            }
            else
                continue;
            if (wx >= pos.x - halfW && wx <= pos.x + halfW && wy >= pos.y - halfH && wy <= pos.y + halfH) {
                const z = e.text ? e.text.z : (e.sprite?.z ?? 0);
                if (z >= bestZ) {
                    bestZ = z;
                    best = e;
                }
            }
        }
        return best;
    }
}
//# sourceMappingURL=game.js.map