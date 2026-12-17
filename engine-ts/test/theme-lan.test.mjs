import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_THEMES, DEFAULT_THEME, LIGHT_THEME, parseTheme, serializeTheme, applyTheme } from '../dist/theme.js';
import { joinUrl, guestPageUrl, parseManualEntry, joinQR, joinQRSvg } from '../dist/lan-discovery.js';

test('P3: theme packs round-trip and validate', () => {
  assert.ok(BUILTIN_THEMES.length >= 2);
  for (const t of BUILTIN_THEMES) {
    assert.ok(t.id && t.title && Object.keys(t.vars).length > 0);
    assert.equal(parseTheme(serializeTheme(t)).id, t.id);
  }
  assert.throws(() => parseTheme('{"id":"x"}'), /invalid theme/);
  assert.throws(() => parseTheme('{"id":"x","title":"y","vars":{"bg":"red"}}'), /CSS custom properties/);
});

test('P3: applyTheme sets every CSS custom property (node-safe with a fake root)', () => {
  const set = new Map();
  const fakeRoot = { style: { setProperty: (k, v) => set.set(k, v) } };
  applyTheme(LIGHT_THEME, fakeRoot);
  assert.equal(set.get('--bg'), LIGHT_THEME.vars['--bg']);
  for (const k of Object.keys(LIGHT_THEME.vars)) assert.ok(set.has(k), k);
  assert.equal(DEFAULT_THEME.id, 'default-light');
  assert.equal(DEFAULT_THEME.vars['--c-bg'], '#FBF6EF');
});

test('P3: LAN discovery fallback builds join URLs / QRs and parses manual IP entry', async () => {
  assert.equal(joinUrl('192.168.1.5', 8096), 'ws://192.168.1.5:8096/');
  assert.equal(joinUrl('10.0.0.2', 8080, { game: 'uno', room: 'r1' }), 'ws://10.0.0.2:8080/?game=uno&room=r1');
  const page = guestPageUrl('http://h/ts-games/games.html', '192.168.1.5', 8096, { game: 'doudizhu' });
  assert.match(page, /server=ws(%3A|:)/i);
  assert.match(page, /game=doudizhu/);
  assert.equal(parseManualEntry('192.168.1.5:8096'), 'ws://192.168.1.5:8096/');
  assert.equal(parseManualEntry('myhost'), 'ws://myhost:8096/');
  assert.equal(parseManualEntry('ws://h:9000/x'), 'ws://h:9000/x');
  const qr = await joinQR('192.168.1.5', 8096, { room: 'lobby' });
  assert.ok(qr.size >= 21);
  assert.match(await joinQRSvg('192.168.1.5', 8096), /<svg/);
});
