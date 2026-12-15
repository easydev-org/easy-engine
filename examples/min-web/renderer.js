// The JS "render library" — stands in for PixiJS/OGL. It only receives draw calls from Rust.
// A real adapter would translate these into WebGL/WebGPU calls.
globalThis.__sprites = [];
globalThis.__frames = 0;

globalThis.makeRenderer = function () {
  return {
    drawSprite(x, y, tint) {
      // record what Rust asked us to draw
      globalThis.__sprites.push({ x, y, tint });
    },
    frameCount() {
      return ++globalThis.__frames;
    },
  };
};
