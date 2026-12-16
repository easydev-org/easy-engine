// Tween + sequence system. Drive any numeric/object property over time with easing. The engine
// ticks tweens each frame; the card game uses them for pop-in, floating numbers, slide, flip.
import { Ease, lerp } from './types.js';
export class Tweens {
    jobs = [];
    /** Animate a numeric property. Returns a handle you can cancel. */
    to(o) {
        const job = {
            get: o.get, set: o.set, from: 0, to: o.to,
            dur: Math.max(0.0001, o.dur ?? 0.3), t: 0,
            ease: o.ease ?? Ease.outQuad, delay: o.delay ?? 0,
            onDone: o.onDone, done: false,
        };
        job.from = o.get();
        this.jobs.push(job);
        return {
            cancel: () => { job.done = true; },
            get finished() { return job.done; },
        };
    }
    /** Convenience: tween a plain object field. e.g. tweens.prop(obj,'alpha',1,0.3) */
    prop(obj, key, to, dur = 0.3, ease = Ease.outQuad) {
        return this.to({
            get: () => Number(obj[key]),
            set: (v) => { obj[key] = v; },
            to, dur, ease,
        });
    }
    /** Run a callback after a delay (still ticked by the engine, cancels with clear()). */
    delay(sec, cb) {
        const job = {
            get: () => 0, set: () => { }, from: 0, to: 0, dur: Math.max(0.0001, sec), t: 0,
            ease: Ease.linear, delay: 0, done: false, onDone: cb,
        };
        this.jobs.push(job);
        return { cancel: () => { job.done = true; }, get finished() { return job.done; } };
    }
    update(dt) {
        for (let i = this.jobs.length - 1; i >= 0; i--) {
            const j = this.jobs[i];
            if (j.done) {
                this.jobs.splice(i, 1);
                continue;
            }
            if (j.delay > 0) {
                j.delay -= dt;
                continue;
            }
            j.t += dt;
            const k = Math.min(1, j.t / j.dur);
            j.set(lerp(j.from, j.to, j.ease(k)));
            if (k >= 1) {
                j.done = true;
                j.onDone?.();
                this.jobs.splice(i, 1);
            }
        }
    }
    clear() { this.jobs = []; }
    get size() { return this.jobs.length; }
}
//# sourceMappingURL=tween.js.map