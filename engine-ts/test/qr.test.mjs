import test from 'node:test';
import assert from 'node:assert/strict';
import { makeQR } from '../dist/qr.js';

// Decode the QR matrix with a REAL decoder (jsQR) to prove it's a scannable QR, not just "some squares".
async function decode(qr) {
  const { default: jsQR } = await import('jsqr');
  const margin = 4, scale = 4;
  const dim = (qr.size + margin * 2) * scale;
  const px = new Uint8ClampedArray(dim * dim * 4).fill(255);
  for (let r = 0; r < qr.size; r++) for (let c = 0; c < qr.size; c++) {
    if (!qr.modules[r][c]) continue;
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
      const x = (c + margin) * scale + dx, y = (r + margin) * scale + dy, i = (y * dim + x) * 4;
      px[i] = 0; px[i + 1] = 0; px[i + 2] = 0;
    }
  }
  const res = jsQR(px, dim, dim);
  return res ? res.data : null;
}

test('P3: generated QR codes are scannable and decode back to the exact text', async () => {
  const texts = [
    'ws://192.168.1.42:8096/',
    'ws://10.0.0.7:8080/?game=blackjack&room=lobby',
    'easy-engine://join?host=192.168.1.5&port=8096&game=doudizhu',
    'https://example.com/x?a=1&b=2&c=doudizhu&room=ABC123',
  ];
  for (const t of texts) {
    const qr = makeQR(t);
    assert.ok(qr.size === qr.version * 4 + 17, 'matrix size matches version');
    assert.ok(qr.modules.length === qr.size && qr.modules.every((r) => r.length === qr.size), 'square matrix');
    const decoded = await decode(qr);
    assert.equal(decoded, t, `QR decodes back to: ${t}`);
  }
});

test('P3: a longer payload (bigger version) also decodes', async () => {
  const t = 'ws://192.168.100.200:8096/?game=sanguosha&room=' + 'X'.repeat(40);
  const qr = makeQR(t);
  assert.ok(qr.version >= 3, `picked version ${qr.version}`);
  assert.equal(await decode(qr), t);
});
