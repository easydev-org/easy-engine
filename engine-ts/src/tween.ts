// Tween + sequence system. Drive any numeric/object property over time with easing. The engine
// ticks tweens each frame; the card game uses them for pop-in, floating numbers, slide, flip.
import { Ease, lerp, type EaseFn } from './types.js';

type Getter = () => number;
type Setter = (v: number) => void;

interface TweenJob {
  get: Getter;
  set: Setter;
  from: number;
  to: number;
  dur: number;
  t: number;
  ease: EaseFn;
  delay: number;
  onDone?: () => void;
  done: boolean;
}

export class Tweens {
  private jobs: TweenJob[] = [];

  /** Animate a numeric property. Returns a handle you can cancel. */
  to(o: {
    get: Getter; set: Setter; to: number;
    dur?: number; ease?: EaseFn; delay?: number; onDone?: () => void;
  }): TweenHandle {
    const job: TweenJob = {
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
  prop<T extends object>(obj: T, key: keyof T, to: number, dur = 0.3, ease: EaseFn = Ease.outQuad) {
    return this.to({
      get: () => Number(obj[key]),
      set: (v) => { (obj[key] as unknown as number) = v; },
      to, dur, ease,
    });
  }

  /** Run a callback after a delay (still ticked by the engine, cancels with clear()). */
  delay(sec: number, cb: () => void): TweenHandle {
    const job: TweenJob = {
      get: () => 0, set: () => {}, from: 0, to: 0, dur: Math.max(0.0001, sec), t: 0,
      ease: Ease.linear, delay: 0, done: false, onDone: cb,
    };
    this.jobs.push(job);
    return { cancel: () => { job.done = true; }, get finished() { return job.done; } };
  }

  update(dt: number) {
    for (let i = this.jobs.length - 1; i >= 0; i--) {
      const j = this.jobs[i]!;
      if (j.done) { this.jobs.splice(i, 1); continue; }
      if (j.delay > 0) { j.delay -= dt; continue; }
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

export interface TweenHandle { cancel(): void; readonly finished: boolean; }
