// Performance budget gate with rolling trend tracking. Measures the fixed-step update loop over a
// realistic entity count, appends the result to perf/history.jsonl, and gates on the TRAILING-WINDOW
// median (regression threshold vs recent history) — falling back to perf/budget.json on the first run.
// Run: node e2e/perf-gate.mjs [--update]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { World, sprite } from '../dist/ecs.js';
import { accumulatorSteps, advanceFrame } from '../dist/logic.js';
import { trendBaseline, withinRegression } from '../dist/trend.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const perfDir = path.join(here, '..', 'perf');
const budgetPath = path.join(perfDir, 'budget.json');
const historyPath = path.join(perfDir, 'history.jsonl');
const update = process.argv.includes('--update');

const N = 2000;
const FRAMES = 600;
const STEP = 1 / 60;
const WINDOW = 10;
const FACTOR = 4.0; // regression tolerance: CI/local machine variance can reach ~2x, so a 4x bound avoids flakes while still catching genuine regressions

function buildWorld(n) {
  const w = new World();
  for (let i = 0; i < n; i++) {
    const e = w.spawn({ name: `e${i}` });
    e.transform.pos.x = (i * 37) % 1000; e.transform.pos.y = (i * 53) % 1000;
    e.sprite = sprite({ w: 16, h: 16, tint: 0x888888, frames: 4, fps: 10 });
  }
  return w;
}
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
  for (let i = 0; i < 120; i++) step(world, STEP);
  const samples = [];
  for (let i = 0; i < FRAMES; i++) {
    const t0 = performance.now();
    step(world, STEP);
    accumulatorSteps(0, STEP, STEP);
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)];
  const p95 = samples[Math.floor(samples.length * 0.95)];
  return { median, p95 };
}
function loadHistory() {
  if (!existsSync(historyPath)) return [];
  return readFileSync(historyPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

const { median: medianMs, p95: p95Ms } = measure();
const sample = { t: new Date().toISOString(), medianMs: +medianMs.toFixed(4), p95Ms: +p95Ms.toFixed(4), entities: N, frames: FRAMES };
console.log(`perf: ${N} entities, median ${sample.medianMs}ms, p95 ${sample.p95Ms}ms`);

if (update) {
  mkdirSync(perfDir, { recursive: true });
  writeFileSync(budgetPath, JSON.stringify({ version: 1, entities: N, frames: FRAMES, medianMs: sample.medianMs, p95Ms: sample.p95Ms, marginX: FACTOR, note: 'seed baseline; trend gate uses rolling history' }, null, 2) + '\n');
  writeFileSync(historyPath, JSON.stringify(sample) + '\n');
  console.log('seeded budget + history');
  process.exit(0);
}

const history = loadHistory();
const trend = trendBaseline(history, sample, WINDOW);
let baselineMedian = trend.baselineMedianMs;
let baselineP95 = trend.baselineP95Ms;
let source = `trend(last ${trend.windowSize})`;
if (trend.windowSize === 0 && existsSync(budgetPath)) {
  const b = JSON.parse(readFileSync(budgetPath, 'utf8'));
  baselineMedian = b.medianMs; baselineP95 = b.p95Ms; source = 'seed budget';
}

let failures = 0;
const check = (name, measured, baseline) => {
  const r = withinRegression(measured, baseline, FACTOR);
  console.log(`  ${r.ok ? 'ok  ' : 'FAIL'} ${name}: ${measured.toFixed(4)}ms <= ${r.limit.toFixed(4)}ms (baseline ${baseline.toFixed(4)} from ${source} x${FACTOR})`);
  if (!r.ok) failures++;
};
check('median', sample.medianMs, baselineMedian);
check('p95', sample.p95Ms, baselineP95);

const hitch = accumulatorSteps(0, 1.0, STEP).steps;
const hitchOk = hitch <= 7;
console.log(`  ${hitchOk ? 'ok  ' : 'FAIL'} dt-hitch 1.0s clamped to ${hitch} steps (<=7)`);
if (!hitchOk) failures++;

if (!process.env.PERF_NO_RECORD) {
  const keep = [...history, sample].slice(-200);
  mkdirSync(perfDir, { recursive: true });
  writeFileSync(historyPath, keep.map((s) => JSON.stringify(s)).join('\n') + '\n');
  console.log(`  recorded sample -> perf/history.jsonl (${keep.length} entries)`);
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'}: perf trend ${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
