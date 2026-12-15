// Performance trend tracking: fold a series of measurements into a trailing-window median and detect
// regressions against that baseline (rather than a single frozen number). Pure and testable.

export interface PerfSample {
  /** ISO timestamp */
  t: string;
  /** median per-step time (ms) */
  medianMs: number;
  /** p95 per-step time (ms) */
  p95Ms: number;
  entities: number;
  frames: number;
}

/** Median of a numeric array (0 for empty). Does not mutate the input. */
export function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const a = [...xs].sort((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid]! : (a[mid - 1]! + a[mid]!) / 2;
}

/** Take the last `window` samples (most recent), preserving order. */
export function trailingWindow<T>(samples: T[], window: number): T[] {
  if (window <= 0) return [];
  return samples.length <= window ? samples.slice() : samples.slice(samples.length - window);
}

export interface TrendResult {
  /** median of the trailing window's medianMs values */
  baselineMedianMs: number;
  /** median of the trailing window's p95Ms values */
  baselineP95Ms: number;
  /** how many samples were used (after excluding the current one if included) */
  windowSize: number;
}

/**
 * Compute a trend baseline from a history of samples. The `current` sample (the run being measured) is
 * EXCLUDED from the baseline so a new slow run doesn't inflate its own baseline. Returns zeros when
 * there is no prior history (first run — nothing to compare against yet).
 */
export function trendBaseline(history: PerfSample[], current: PerfSample, window = 10): TrendResult {
  // history may or may not already include the current sample; drop any sample identical to current
  const prior = history.filter((s) => s !== current && !(s.t === current.t && s.medianMs === current.medianMs));
  const win = trailingWindow(prior, window);
  if (win.length === 0) return { baselineMedianMs: 0, baselineP95Ms: 0, windowSize: 0 };
  return {
    baselineMedianMs: median(win.map((s) => s.medianMs)),
    baselineP95Ms: median(win.map((s) => s.p95Ms)),
    windowSize: win.length,
  };
}

export interface RegressionCheck { ok: boolean; limit: number; baseline: number; ratio: number; }

/** Is `measured` within `baseline * factor`? (ratio = factor headroom). If baseline is 0, pass. */
export function withinRegression(measured: number, baseline: number, factor: number): RegressionCheck {
  if (baseline <= 0) return { ok: true, limit: 0, baseline, ratio: factor };
  const limit = baseline * factor;
  return { ok: measured <= limit, limit, baseline, ratio: factor };
}
