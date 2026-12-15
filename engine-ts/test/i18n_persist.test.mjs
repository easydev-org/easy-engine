import test from 'node:test';
import assert from 'node:assert/strict';
import { I18n } from '../dist/i18n.js';

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), _m: m };
}

const tables = { en: { hi: 'Hello' }, zh: { hi: '你好' }, ar: { hi: 'مرحبا' } };

test('persists the locale to storage on setLocale', () => {
  const st = memStorage();
  const i = new I18n({ tables, base: 'en', storageKey: 'k', storage: st });
  i.setLocale('zh');
  assert.equal(st.getItem('k'), 'zh');
});

test('restores a persisted locale on construction', () => {
  const st = memStorage();
  st.setItem('k', 'ar');
  const i = new I18n({ tables, base: 'en', initial: 'en', storageKey: 'k', storage: st });
  assert.equal(i.locale, 'ar');
  assert.equal(i.direction, 'rtl');
});

test('ignores a persisted locale that is not in the tables', () => {
  const st = memStorage();
  st.setItem('k', 'xx');
  const i = new I18n({ tables, base: 'en', initial: 'zh', storageKey: 'k', storage: st });
  assert.equal(i.locale, 'zh', 'falls back to initial when persisted locale is unknown');
});

test('no storageKey means no persistence side-effects', () => {
  const st = memStorage();
  const i = new I18n({ tables, base: 'en', storageKey: undefined, storage: st });
  i.setLocale('zh');
  assert.equal(st._m.size, 0, 'nothing written without storageKey');
});

test('stored locale survives a simulated reload (new instance) and keeps RTL', () => {
  const st = memStorage();
  const i1 = new I18n({ tables, base: 'en', storageKey: 'k', storage: st });
  i1.setLocale('ar');
  // simulate reload: new instance over the same storage
  const i2 = new I18n({ tables, base: 'en', initial: 'en', storageKey: 'k', storage: st });
  assert.equal(i2.locale, 'ar');
  assert.equal(i2.direction, 'rtl');
  assert.equal(i2.t('hi'), 'مرحبا');
});
