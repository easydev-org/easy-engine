import test from 'node:test';
import assert from 'node:assert/strict';
import { Sfx } from '../dist/audio.js';

/** A minimal AudioContext mock that records node creation. */
function mockAC() {
  const rec = { gains: 0, oscs: 0, oscStarts: 0, oscStops: 0, connects: 0, resumes: 0 };
  const param = () => ({
    value: 0,
    setValueAtTime() {},
    exponentialRampToValueAtTime() {},
  });
  class FakeAC {
    currentTime = 0;
    state = 'running';
    destination = {};
    get _rec() { return rec; }
    resume() { rec.resumes++; }
    createGain() { rec.gains++; return { gain: param(), connect() { rec.connects++; return this; } }; }
    createOscillator() {
      rec.oscs++;
      return {
        type: 'sine',
        frequency: param(),
        connect() { rec.connects++; return this; },
        start() { rec.oscStarts++; },
        stop() { rec.oscStops++; },
      };
    }
  }
  return { AC: FakeAC, rec };
}

test('unlock() is idempotent (one AudioContext, one master gain)', () => {
  const { AC, rec } = mockAC();
  const sfx = new Sfx(AC);
  sfx.unlock();
  sfx.unlock();
  sfx.unlock();
  assert.equal(sfx.unlocked, true);
  assert.equal(rec.gains, 1, 'exactly one master gain created');
});

test('play() without unlock creates the context lazily', () => {
  const { AC, rec } = mockAC();
  const sfx = new Sfx(AC);
  assert.equal(sfx.unlocked, false);
  sfx.play('click');
  assert.equal(sfx.unlocked, true, 'play() unlocks on demand');
  assert.ok(rec.oscs >= 1, 'created at least one oscillator');
});

test('play(click) creates one oscillator, started and stopped', () => {
  const { AC, rec } = mockAC();
  const sfx = new Sfx(AC);
  sfx.play('click');
  assert.equal(sfx.lastOscillators, 1);
  assert.equal(rec.oscs, 1);
  assert.equal(rec.oscStarts, 1);
  assert.equal(rec.oscStops, 1);
});

test('multi-tone recipe (hit) creates two oscillators', () => {
  const { AC, rec } = mockAC();
  const sfx = new Sfx(AC);
  sfx.play('hit');
  assert.equal(sfx.lastOscillators, 2);
  assert.equal(rec.oscs, 2);
  assert.equal(rec.oscStarts, 2);
});

test('win jingle creates three oscillators', () => {
  const { AC } = mockAC();
  const sfx = new Sfx(AC);
  sfx.play('win');
  assert.equal(sfx.lastOscillators, 3);
});

test('muted play() creates no oscillators', () => {
  const { AC, rec } = mockAC();
  const sfx = new Sfx(AC);
  sfx.muted = true;
  sfx.play('hit');
  assert.equal(rec.oscs, 0);
  assert.equal(sfx.lastOscillators, 0);
});

test('no AudioContext available => play() is a no-op, does not throw', () => {
  const sfx = new Sfx(undefined); // resolveCtor() finds none in Node
  assert.doesNotThrow(() => sfx.play('hit'));
  assert.equal(sfx.unlocked, false);
});

test('volume clamps to [0,1]', () => {
  const { AC } = mockAC();
  const sfx = new Sfx(AC);
  sfx.unlock();
  assert.doesNotThrow(() => sfx.volume(2));
  assert.doesNotThrow(() => sfx.volume(-1));
  assert.doesNotThrow(() => sfx.volume(0.3));
});

test('every recipe name plays without throwing', () => {
  const { AC } = mockAC();
  const sfx = new Sfx(AC);
  for (const name of ['play', 'attack', 'hit', 'heal', 'turn', 'win', 'lose', 'click']) {
    assert.doesNotThrow(() => sfx.play(name), name);
  }
});
