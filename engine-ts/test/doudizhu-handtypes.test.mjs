import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, beats } from '../dist/cardengine/games/doudizhu.js';

const V = { '3':3,'4':4,'5':5,'6':6,'7':7,'8':8,'9':9,'10':10,'J':11,'Q':12,'K':13,'A':14,'2':15,'小王':16,'大王':17 };
const c = (arr) => classify(arr.map((x) => V[x]));

test('doudizhu: 四带二 (four + two singles) is a valid hand', () => {
  const p = c(['9','9','9','9','3','5']);
  assert.equal(p?.type, 'four2single');
  assert.equal(p.rank, 9);
});

test('doudizhu: 四带两对 (four + two pairs) is a valid hand', () => {
  const p = c(['9','9','9','9','3','3','5','5']);
  assert.equal(p?.type, 'four2pair');
});

test('doudizhu: 飞机 (two consecutive triples) is valid, and a longer airplane', () => {
  assert.equal(c(['3','3','3','4','4','4'])?.type, 'airplane');
  const long = c(['3','3','3','4','4','4','5','5','5']);
  assert.equal(long?.type, 'airplane');
  assert.equal(long.len, 3, 'three consecutive triples');
});

test('doudizhu: 飞机带单/带对 wings', () => {
  assert.equal(c(['3','3','3','4','4','4','7','9'])?.type, 'airplane1');
  assert.equal(c(['3','3','3','4','4','4','7','7','9','9'])?.type, 'airplane2');
});

test('doudizhu: airplane and four-with-two compare within their own type', () => {
  // higher airplane beats lower airplane (same length)
  assert.equal(beats(c(['4','4','4','5','5','5']), c(['3','3','3','4','4','4'])), true);
  // different length airplane cannot beat
  assert.equal(beats(c(['4','4','4','5','5','5']), c(['3','3','3','4','4','4','5','5','5'])), false);
  // a bomb still beats any airplane
  assert.equal(beats(c(['7','7','7','7']), c(['3','3','3','4','4','4'])), true);
});

test('doudizhu: an invalid 4+1 is rejected (four-with-two needs exactly two kickers)', () => {
  assert.equal(c(['9','9','9','9','3']), null, '4+1 is not a legal hand');
});
