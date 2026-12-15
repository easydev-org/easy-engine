// Browser entry: boot PixiJS, then create the Rust Game (which drives the renderer), then loop.
// Exposes window.__engine for headless verification / the phone editor.
import { bootPixi } from './renderer.mjs';

const stat = document.getElementById('stat');
try {
  await bootPixi();

  // wasm-bindgen web target: init() must be awaited before constructing Game.
  const wasm = await import('./pkg/pixi_2d.js');
  await wasm.default();

  const game = new wasm.Game(); // Rust ctor calls createRenderer() + draws the first frame
  window.__engine = { game, wasm, ready: true };

  let last = performance.now();
  let acc = 0;
  const FIXED = 1 / 60;

  function frame(now) {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    acc += dt;
    while (acc >= FIXED) {
      game.step(FIXED); // deterministic Rust tick
      acc -= FIXED;
    }
    stat.textContent = `tick=${game.tick} (Rust)  draws=${game.drawn}`;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
} catch (e) {
  stat.textContent = 'ERROR: ' + (e && e.message ? e.message : e);
  window.__engine = { ready: false, error: String(e) };
  console.error(e);
}
