// End-to-end proof of "Rust core + JS render library" (path B):
//   Rust simulation (wasm) computes positions; JS renderer receives drawSprite calls.
require('./renderer.js'); // installs global makeRenderer (the JS render library)
const { Game } = require('./pkg/min_web.js');

const g = new Game();
for (let i = 0; i < 60; i++) g.step(1.0 / 60.0); // 60 deterministic steps at 1/60s

const sprites = globalThis.__sprites;
console.log('Rust tick      =', g.tick);
console.log('Rust x         =', g.x.toFixed(3));
console.log('render calls   =', sprites.length);
console.log('first/last x   =', sprites[0].x.toFixed(2), '/', sprites[59].x.toFixed(2));
console.log('tint (hex)     =', sprites[0].tint.toString(16));

const ok = Math.abs(g.x - 60.0) < 0.01
  && sprites.length === 60
  && sprites[0].tint === 0x33cc66;
console.log(ok ? 'PASS: Rust core drove the JS renderer for 60 steps' : 'FAIL');
process.exit(ok ? 0 : 1);
