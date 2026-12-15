// Real PixiJS renderer — the JS "render library" side of path B.
// It exposes exactly the boundary the Rust core calls: createRenderer() / drawSprite() / drawnCount().
import * as PIXI from 'pixi.js';

const W = 640, H = 480;
let app;
const sprites = new Map(); // id -> PIXI.Graphics
let drawnTotal = 0;

export async function bootPixi() {
  app = new PIXI.Application();
  await app.init({ width: W, height: H, background: '#101418', antialias: true });
  document.body.appendChild(app.canvas);
  return app;
}

// Called from Rust (wasm-bindgen) via the extern "createRenderer". Because wasm init is async,
// the demo awaits bootPixi() once, then constructs Game.
globalThis.createRenderer = function () {
  return {
    drawSprite(id, x, y, tint) {
      let g = sprites.get(id);
      if (!g) {
        g = new PIXI.Graphics();
        sprites.set(id, g);
        app.stage.addChild(g);
      }
      g.clear();
      g.rect(-16, -16, 32, 32).fill(tint);
      g.x = x;
      g.y = y;
      drawnTotal += 1;
    },
    drawnCount() {
      return drawnTotal;
    },
  };
};
