// Pure, testable game-logic helpers extracted from the frame loop so they can be unit-tested without
// a browser or Pixi. render.ts / game.ts call these; the math lives here.
/**
 * Consume `dt` (clamped to maxDt to survive tab-switch hitches) into a fixed-step accumulator.
 * Returns how many fixed `step` intervals are ready to run and the leftover accumulator.
 */
export function accumulatorSteps(acc, dt, step, maxDt = 0.1) {
    let a = acc + Math.min(Math.max(0, dt), maxDt);
    let steps = 0;
    // guard against a pathological step<=0 to avoid an infinite loop
    if (step > 0) {
        while (a >= step) {
            a -= step;
            steps++;
            if (steps > 10000)
                break;
        }
    }
    return { steps, acc: a };
}
/**
 * Advance a horizontal sprite-strip animation. `frameTime` accumulates seconds; every `1/fps` seconds
 * the frame advances by one, wrapping at `count`. If count<=1 or fps<=0 the animation is static.
 */
export function advanceFrame(frame, frameTime, dt, fps, count) {
    if (count <= 1 || fps <= 0 || dt <= 0)
        return { frame: frame ?? 0, frameTime: frameTime ?? 0 };
    let ft = (frameTime ?? 0) + dt;
    let f = frame ?? 0;
    const per = 1 / fps;
    while (ft >= per) {
        ft -= per;
        f = (f + 1) % count;
    }
    return { frame: f, frameTime: ft };
}
/**
 * Run the fixed-step loop with error isolation: a throw inside `step` (or `after`) increments the error
 * count and does NOT abort the loop or skip the remaining accounting — the frame loop must survive a
 * bad frame. Returns the number of steps run, leftover acc, and how many errors were swallowed.
 */
export function runStepLoop(acc, dt, stepSize, hooks, maxDt = 0.1) {
    const { steps, acc: next } = accumulatorSteps(acc, dt, stepSize, maxDt);
    const cap = hooks.maxSteps ?? 10000;
    let errors = 0;
    let ran = 0;
    for (let i = 0; i < Math.min(steps, cap); i++) {
        try {
            hooks.step(stepSize);
        }
        catch {
            errors++;
        }
        ran++;
    }
    if (hooks.after) {
        try {
            hooks.after();
        }
        catch {
            errors++;
        }
    }
    // if we capped, drop the backlog so we don't spiral
    const leftover = steps > cap ? 0 : next;
    return { steps: ran, acc: leftover, errors };
}
/** Compute the uniform scale to fit a game canvas (w×h) into a viewport (innerW×innerH), preserving
 * aspect ratio and centring. Returns a positive scale (min of the two axes). */
export function fitScale(innerW, innerH, w, h) {
    if (w <= 0 || h <= 0)
        return 1;
    const k = Math.min(innerW / w, innerH / h);
    return k > 0 ? k : 1;
}
//# sourceMappingURL=logic.js.map