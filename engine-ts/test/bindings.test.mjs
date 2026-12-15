import test from 'node:test';
import assert from 'node:assert/strict';
import { KeyBindings, DEFAULT_BINDINGS } from '../dist/bindings.js';

test('default bindings map keys to actions', () => {
  const b = new KeyBindings();
  assert.equal(b.actionFor('ArrowLeft'), 'left');
  assert.equal(b.actionFor('a'), 'left');
  assert.equal(b.actionFor(' '), 'action');
  assert.equal(b.actionFor('Z'), undefined);
});

test('actionFor returns the first matching action', () => {
  const b = new KeyBindings({ jump: ['Space'], confirm: ['Space'] });
  const a = b.actionFor('Space');
  assert.ok(a === 'jump' || a === 'confirm');
});

test('setKeys remaps an action', () => {
  const b = new KeyBindings();
  b.setKeys('left', ['j']);
  assert.equal(b.actionFor('j'), 'left');
  assert.equal(b.actionFor('ArrowLeft'), undefined); // old key unbound
  assert.deepEqual(b.keysFor('left'), ['j']);
});

test('addKey keeps existing keys', () => {
  const b = new KeyBindings({ left: ['a'] });
  b.addKey('left', 'h');
  assert.deepEqual(b.keysFor('left').sort(), ['a', 'h']);
});

test('removeKey unbinds one key', () => {
  const b = new KeyBindings({ left: ['a', 'h'] });
  b.removeKey('left', 'a');
  assert.deepEqual(b.keysFor('left'), ['h']);
});

test('round-trips through JSON', () => {
  const b = new KeyBindings({ jump: ['Space', 'k'], fire: ['f'] });
  const json = b.toJSON();
  const b2 = KeyBindings.fromJSON(json);
  assert.deepEqual(b2.keysFor('jump').sort(), ['Space', 'k']);
  assert.equal(b2.actionFor('f'), 'fire');
});

test('reset() restores defaults', () => {
  const b = new KeyBindings();
  b.setKeys('left', ['q']);
  b.reset();
  assert.equal(b.actionFor('ArrowLeft'), 'left');
  assert.equal(b.actionFor('q'), undefined);
});

test('existing demo actions remain bound after refactor (regression)', () => {
  // the card game / platformer query these names; they must still exist by default
  for (const a of ['left', 'right', 'up', 'down', 'action']) {
    assert.ok(DEFAULT_BINDINGS[a] && DEFAULT_BINDINGS[a].length > 0, `${a} has default keys`);
  }
});
