const RECIPES = {
    play: [{ type: 'triangle', freq: 440, to: 660, dur: 0.12, gain: 0.18 }],
    attack: [{ type: 'sawtooth', freq: 220, to: 110, dur: 0.12, gain: 0.16 }],
    hit: [{ type: 'square', freq: 180, to: 80, dur: 0.16, gain: 0.2 },
        { type: 'triangle', freq: 90, dur: 0.2, gain: 0.12, delay: 0.02 }],
    heal: [{ type: 'sine', freq: 520, to: 780, dur: 0.18, gain: 0.16 },
        { type: 'sine', freq: 780, to: 1040, dur: 0.16, gain: 0.12, delay: 0.1 }],
    turn: [{ type: 'sine', freq: 600, dur: 0.1, gain: 0.12 },
        { type: 'sine', freq: 900, dur: 0.1, gain: 0.12, delay: 0.09 }],
    click: [{ type: 'square', freq: 300, dur: 0.05, gain: 0.08 }],
    win: [{ type: 'triangle', freq: 523, dur: 0.12, gain: 0.18 },
        { type: 'triangle', freq: 659, dur: 0.12, gain: 0.18, delay: 0.12 },
        { type: 'triangle', freq: 784, dur: 0.18, gain: 0.18, delay: 0.24 }],
    lose: [{ type: 'sawtooth', freq: 440, to: 220, dur: 0.4, gain: 0.16 }],
};
export class Sfx {
    ctx;
    master;
    ctor;
    muted = false;
    /** oscillators created by the last play() — for tests / inspection */
    lastOscillators = 0;
    constructor(ctor) { this.ctor = ctor; }
    resolveCtor() {
        if (this.ctor)
            return this.ctor;
        const w = globalThis;
        return w.AudioContext ?? w.webkitAudioContext;
    }
    /** Call from a user gesture (pointerdown) to unlock audio on iOS/Safari. Idempotent. */
    unlock() {
        if (this.ctx) {
            if (this.ctx.state === 'suspended')
                void this.ctx.resume();
            return;
        }
        const AC = this.resolveCtor();
        if (!AC)
            return;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.5;
        this.master.connect(this.ctx.destination);
    }
    get unlocked() { return this.ctx !== undefined; }
    volume(v) { if (this.master)
        this.master.gain.value = Math.max(0, Math.min(1, v)); }
    play(name) {
        if (this.muted)
            return;
        this.unlock();
        const ctx = this.ctx, master = this.master;
        if (!ctx || !master)
            return;
        const now = ctx.currentTime;
        let count = 0;
        for (const t of RECIPES[name] ?? []) {
            const osc = ctx.createOscillator();
            const g = ctx.createGain();
            const start = now + (t.delay ?? 0);
            osc.type = t.type;
            osc.frequency.setValueAtTime(t.freq, start);
            if (t.to !== undefined)
                osc.frequency.exponentialRampToValueAtTime(Math.max(1, t.to), start + t.dur);
            const peak = t.gain ?? 0.15;
            g.gain.setValueAtTime(0.0001, start);
            g.gain.exponentialRampToValueAtTime(peak, start + 0.01);
            g.gain.exponentialRampToValueAtTime(0.0001, start + t.dur);
            osc.connect(g);
            g.connect(master);
            osc.start(start);
            osc.stop(start + t.dur + 0.02);
            count++;
        }
        this.lastOscillators = count;
    }
}
//# sourceMappingURL=audio.js.map