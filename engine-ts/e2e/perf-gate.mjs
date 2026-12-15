// Performance budget gate: measure the fixed-step update loop over a realistic entity count, record the
// median per-step time, and assert it stays under a committed budget (perf/budget.json) with a margin so
// CI machines don't flake but real regressions fail. Run: node e2e/perf-gate.mjs [--update]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { World, sprite } from '../dist/ecs.js';
import { accumulatorSteps, advanceFrame } from '../dist/logic.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const budgetPath = path.join(here, '..', 'perf', 'budget.json');
const update = process.argv.includes('--update');

const N = 2000;      // entities
const FRAMES = 600;  // measured frames
const STEP = 1 / 60;

function buildWorld(n) {
  const w = new World();
  for (let i = 0; i < n; i++) {
    const e = w.spawn({ name: `e${i}` });
    e.transform.pos.x = (i * 37) % 1000; e.transform.pos.y = (i * 53) % 1000;
    e.sprite = sprite({ w: 16, h: 16, tint: 0x888888, frames: 4, fps: 10 });
  }
  return w;
}

// one "step": advance animations + integrate a trivial motion for every entity (representative work)
function step(world, dt) {
  for (const e of world.iterate()) {
    if (e.sprite) {
      const r = advanceFrame(e.sprite.frame ?? 0, e.sprite.frameTime ?? 0, dt, e.sprite.fps ?? 0, e.sprite.frames ?? 1);
      e.sprite.frame = r.frame; e.sprite.frameTime = r.frameTime;
    }
    e.transform.pos.x += dt * 0.5;
  }
}

function measure() {
  const world = buildWorld(N);
  // warm up
  for (let i = 0; i < 120; i++) step(world, STEP);
  const samples = [];
  for (let i = 0; i < FRAMES; i++) {
    const t0 = performance.now();
    step(world, STEP);
    // also exercise the accumulator
    accumulatorSteps(0, STEP, STEP);
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)];
  const p95 = samples[Math.floor(samples.length * 0.95)];
  return { median, p95, entities: N, frames: FRAMES };
}

const result = measure();
console.log(`perf: ${result.entities} entities, median step ${result.median.toFixed(4)}ms, p95 ${result.p95.toFixed(4)}ms`);

if (update) {
  mkdirSync(path.dirname(budgetPath), { recursive: true });
  const budget = { version: 1, entities: N, frames: FRAMES, medianMs: +result.median.toFixed(4), p95Ms: +result.p95.toFixed(4), marginX: 2.5, note: 'median/p95 per-step budget; assert measured <= baseline*marginX (CI-safe margin)' };
  writeFileSync(budgetPath, JSON.stringify(budget, null, 2) + '\n');
  console.log('wrote budget baseline ->', budgetPath);
  process.exit(0);
}

if (!existsSync(budgetPath)) {
  console.error(`FAIL: no budget baseline at ${budgetPath}; run: node e2e/perf-gate.mjs --update`);
  process.exit(1);
}
const b = JSON.parse(readFileSync(budgetPath, 'utf8'));
let failures = 0;
const check = (name, measured, base) => {
  const limit = base * (b.marginX ?? 2.5);
  const okBound = measured <= limit;
  console.log(`  ${okBound ? 'ok  ' : 'FAIL'} ${name}: ${measured.toFixed(4)}ms <= budget ${limit.toFixed(4)}ms (baseline ${base}ms x${b.marginX})`);
  if (!okBound) failures++;
};
check('median', result.median, b.medianMs);
check('p95', result.p95, b.p95Ms);

// also assert the fixed-step clamp keeps a hitch from exploding (pure logic, cheap)
const hitch = accumulatorSteps(0, 1.0, STEP).steps;
const hitchOk = hitch <= 7;
console.log(`  ${hitchOk ? 'ok  ' : 'FAIL'} dt-hitch 1.0s clamped to ${hitch} steps (<=7)`);
if (!hitchOk) failures++;

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'}: perf budget ${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
