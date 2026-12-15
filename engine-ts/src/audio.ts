// Tiny WebAudio sound system: synthesise short SFX (no asset files needed). Lazily creates an
// AudioContext on first user gesture (browsers require it). Games call `sfx.play('hit')`.
export type SfxName = 'play' | 'attack' | 'hit' | 'heal' | 'turn' | 'win' | 'lose' | 'click';

interface Tone {
  type: OscillatorType;
  freq: number;
  to?: number;      // glide target
  dur: number;      // seconds
  gain?: number;    // peak gain
  delay?: number;   // start offset
}

/** Minimal structural type so a mock can be injected in tests (no DOM needed). */
export interface AudioContextLike {
  currentTime: number;
  state: string;
  destination: unknown;
  resume(): Promise<void> | void;
  createGain(): GainNodeLike;
  createOscillator(): OscillatorLike;
}
export interface GainNodeLike {
  gain: { value: number; setValueAtTime(v: number, t: number): void; exponentialRampToValueAtTime(v: number, t: number): void };
  connect(dest: unknown): unknown;
}
export interface OscillatorLike {
  type: string;
  frequency: { setValueAtTime(v: number, t: number): void; exponentialRampToValueAtTime(v: number, t: number): void };
  connect(dest: unknown): unknown;
  start(t: number): void;
  stop(t: number): void;
}
export type AudioContextCtor = new () => AudioContextLike;

const RECIPES: Record<SfxName, Tone[]> = {
  play:   [{ type: 'triangle', freq: 440, to: 660, dur: 0.12, gain: 0.18 }],
  attack: [{ type: 'sawtooth', freq: 220, to: 110, dur: 0.12, gain: 0.16 }],
  hit:    [{ type: 'square',   freq: 180, to: 80,  dur: 0.16, gain: 0.2 },
           { type: 'triangle', freq: 90,             dur: 0.2,  gain: 0.12, delay: 0.02 }],
  heal:   [{ type: 'sine', freq: 520, to: 780, dur: 0.18, gain: 0.16 },
           { type: 'sine', freq: 780, to: 1040, dur: 0.16, gain: 0.12, delay: 0.1 }],
  turn:   [{ type: 'sine', freq: 600, dur: 0.1, gain: 0.12 },
           { type: 'sine', freq: 900, dur: 0.1, gain: 0.12, delay: 0.09 }],
  click:  [{ type: 'square', freq: 300, dur: 0.05, gain: 0.08 }],
  win:    [{ type: 'triangle', freq: 523, dur: 0.12, gain: 0.18 },
           { type: 'triangle', freq: 659, dur: 0.12, gain: 0.18, delay: 0.12 },
           { type: 'triangle', freq: 784, dur: 0.18, gain: 0.18, delay: 0.24 }],
  lose:   [{ type: 'sawtooth', freq: 440, to: 220, dur: 0.4, gain: 0.16 }],
};

export class Sfx {
  private ctx: AudioContextLike | undefined;
  private master: GainNodeLike | undefined;
  private ctor: AudioContextCtor | undefined;
  muted = false;
  /** oscillators created by the last play() — for tests / inspection */
  lastOscillators = 0;

  constructor(ctor?: AudioContextCtor) { this.ctor = ctor; }

  private resolveCtor(): AudioContextCtor | undefined {
    if (this.ctor) return this.ctor;
    const w = globalThis as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
    return w.AudioContext ?? w.webkitAudioContext;
  }

  /** Call from a user gesture (pointerdown) to unlock audio on iOS/Safari. Idempotent. */
  unlock() {
    if (this.ctx) { if (this.ctx.state === 'suspended') void this.ctx.resume(); return; }
    const AC = this.resolveCtor();
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.5;
    this.master.connect(this.ctx.destination);
  }

  get unlocked() { return this.ctx !== undefined; }

  volume(v: number) { if (this.master) this.master.gain.value = Math.max(0, Math.min(1, v)); }

  play(name: SfxName) {
    if (this.muted) return;
    this.unlock();
    const ctx = this.ctx, master = this.master;
    if (!ctx || !master) return;
    const now = ctx.currentTime;
    let count = 0;
    for (const t of RECIPES[name] ?? []) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      const start = now + (t.delay ?? 0);
      osc.type = t.type;
      osc.frequency.setValueAtTime(t.freq, start);
      if (t.to !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(1, t.to), start + t.dur);
      const peak = t.gain ?? 0.15;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(peak, start + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, start + t.dur);
      osc.connect(g); g.connect(master);
      osc.start(start); osc.stop(start + t.dur + 0.02);
      count++;
    }
    this.lastOscillators = count;
  }
}
