import test from 'node:test';
import assert from 'node:assert/strict';
import { I18n } from '../dist/i18n.js';

const tables = {
  en: { hello: 'Hello', greet: 'Hello, {name}!', only_en: 'EN only' },
  zh: { hello: '你好', greet: '你好，{name}！' },
};

test('translates in the active locale', () => {
  const i = new I18n({ tables, base: 'en', initial: 'zh' });
  assert.equal(i.t('hello'), '你好');
});

test('falls back to base locale for missing keys', () => {
  const i = new I18n({ tables, base: 'en', initial: 'zh' });
  assert.equal(i.t('only_en'), 'EN only');
});

test('missing key returns the key itself', () => {
  const i = new I18n({ tables, base: 'en' });
  assert.equal(i.t('nope.missing'), 'nope.missing');
});

test('interpolates {placeholders}', () => {
  const i = new I18n({ tables, base: 'en', initial: 'zh' });
  assert.equal(i.t('greet', { name: '小明' }), '你好，小明！');
  const j = new I18n({ tables, base: 'en' });
  assert.equal(j.t('greet', { name: 'Ada' }), 'Hello, Ada!');
});

test('numeric and missing placeholder params', () => {
  const i = new I18n({ tables: { en: { score: 'Score: {n} {unit}' } }, base: 'en' });
  assert.equal(i.t('score', { n: 42 }), 'Score: 42 {unit}'); // unknown placeholder left intact
});

test('setLocale switches and validates', () => {
  const i = new I18n({ tables, base: 'en' });
  assert.equal(i.setLocale('zh'), true);
  assert.equal(i.locale, 'zh');
  assert.equal(i.setLocale('xx'), false, 'unknown locale rejected');
  assert.equal(i.locale, 'zh', 'locale unchanged on reject');
});

test('setLocale notifies listeners; unsubscribe works', () => {
  const i = new I18n({ tables, base: 'en' });
  let seen = '';
  const off = i.onChange((l) => { seen = l; });
  i.setLocale('zh');
  assert.equal(seen, 'zh');
  off();
  i.setLocale('en');
  assert.equal(seen, 'zh', 'no notification after unsubscribe');
});

test('initial invalid locale falls back to base', () => {
  const i = new I18n({ tables, base: 'en', initial: 'fr' });
  assert.equal(i.locale, 'en');
});

test('has() checks active + base', () => {
  const i = new I18n({ tables, base: 'en', initial: 'zh' });
  assert.equal(i.has('hello'), true);
  assert.equal(i.has('only_en'), true); // via base
  assert.equal(i.has('nope'), false);
});

test('extend() adds/overrides strings', () => {
  const i = new I18n({ tables, base: 'en' });
  i.extend('en', { hello: 'Hi', added: 'New' });
  assert.equal(i.t('hello'), 'Hi');
  assert.equal(i.t('added'), 'New');
});

test('locales lists available tables', () => {
  const i = new I18n({ tables, base: 'en' });
  assert.deepEqual(i.locales.sort(), ['en', 'zh']);
});

// ---- RTL / Arabic ----
const rtlTables = {
  en: { hello: "Hello", greet: "Hello, {name}!" },
  ar: { hello: "مرحبا", greet: "مرحبا، {name}!" },
};

test("Arabic locale translates and interpolates", () => {
  const i = new I18n({ tables: rtlTables, base: "en", initial: "ar" });
  assert.equal(i.t("hello"), "مرحبا");
  assert.equal(i.t("greet", { name: "سارة" }), "مرحبا، سارة!");
});

test("direction is rtl for Arabic, ltr for English", () => {
  const i = new I18n({ tables: rtlTables, base: "en", initial: "ar" });
  assert.equal(i.direction, "rtl");
  assert.equal(i.isRTL, true);
  i.setLocale("en");
  assert.equal(i.direction, "ltr");
  assert.equal(i.isRTL, false);
});

test("custom rtl list is respected", () => {
  const i = new I18n({ tables: rtlTables, base: "en", initial: "en", rtl: ["ar"] });
  i.setLocale("ar");
  assert.equal(i.direction, "rtl");
});

// ---- Japanese + German (LTR) ----
const jadeTables = {
  en: { greet: "Hello, {name}!", dir: "ltr" },
  ja: { greet: "こんにちは、{name}！", dir: "ltr" },
  de: { greet: "Hallo, {name}!", dir: "ltr" },
};

test("Japanese translates and interpolates (LTR)", () => {
  const i = new I18n({ tables: jadeTables, base: "en", initial: "ja" });
  assert.equal(i.t("greet", { name: "花子" }), "こんにちは、花子！");
  assert.equal(i.direction, "ltr");
});

test("German translates and interpolates (LTR)", () => {
  const i = new I18n({ tables: jadeTables, base: "en", initial: "de" });
  assert.equal(i.t("greet", { name: "Hans" }), "Hallo, Hans!");
  assert.equal(i.isRTL, false);
});

test("switching ja/de does not disturb rtl detection", () => {
  const i = new I18n({ tables: { ...jadeTables, ar: { greet: "مرحبا {name}!" } }, base: "en", initial: "ja" });
  assert.equal(i.direction, "ltr");
  i.setLocale("ar");
  assert.equal(i.direction, "rtl");
  i.setLocale("de");
  assert.equal(i.direction, "ltr");
});
