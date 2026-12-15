// Minimal i18n: typed string tables with locale fallback and {placeholder} interpolation. Pure and
// testable; a game asks t('key', {n}) and gets the string in the active locale (falling back to the base
// locale, then the raw key). Locale can be switched at runtime (language toggle).

export type Locale = string;

/** Resolve localStorage if present (browser), else undefined. Access can throw in privacy mode. */
function defaultLocaleStorage(): LocaleStorage | undefined {
  try {
    const ls = (globalThis as unknown as { localStorage?: LocaleStorage }).localStorage;
    return ls ?? undefined;
  } catch { return undefined; }
}
export type Dict = Record<string, string>;
export type Tables = Record<Locale, Dict>;

/** Minimal storage interface (localStorage-compatible) for locale persistence. */
export interface LocaleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface I18nOptions {
  tables: Tables;
  base: Locale;
  initial?: Locale;
  /** locales written right-to-left (e.g. 'ar', 'he', 'fa') */
  rtl?: Locale[];
  /** if set, persist the active locale under this storage key and restore it on construction */
  storageKey?: string;
  /** storage backend (default: localStorage in a browser, none otherwise) — injectable for tests */
  storage?: LocaleStorage;
}

export class I18n {
  private tables: Tables;
  private base: Locale;
  private current: Locale;
  private listeners = new Set<(locale: Locale) => void>();

  private rtl: Set<Locale>;
  private storageKey: string | undefined;
  private storage: LocaleStorage | undefined;
  constructor(opts: I18nOptions) {
    this.tables = opts.tables;
    this.base = opts.base;
    this.rtl = new Set(opts.rtl ?? ['ar', 'he', 'fa', 'ur']);
    this.storageKey = opts.storageKey;
    this.storage = opts.storage ?? (opts.storageKey ? defaultLocaleStorage() : undefined);
    // restore a persisted locale if valid, else fall back to initial/base
    let initial = opts.initial;
    if (this.storage && this.storageKey) {
      try { const saved = this.storage.getItem(this.storageKey); if (saved && this.tables[saved]) initial = saved; } catch { /* ignore */ }
    }
    this.current = initial && this.tables[initial] ? initial : opts.base;
  }

  /** Writing direction of the active locale: 'rtl' for RTL locales, else 'ltr'. */
  get direction(): 'ltr' | 'rtl' { return this.rtl.has(this.current) ? 'rtl' : 'ltr'; }
  /** True if the active locale is right-to-left. */
  get isRTL(): boolean { return this.direction === 'rtl'; }

  get locale(): Locale { return this.current; }
  get locales(): Locale[] { return Object.keys(this.tables); }

  /** Switch locale; returns false if unknown. Notifies onChange listeners. */
  setLocale(locale: Locale): boolean {
    if (!this.tables[locale]) return false;
    if (locale === this.current) return true;
    this.current = locale;
    if (this.storage && this.storageKey) { try { this.storage.setItem(this.storageKey, locale); } catch { /* ignore */ } }
    for (const fn of this.listeners) fn(locale);
    return true;
  }

  /** Register a listener for locale changes; returns an unsubscribe function. */
  onChange(fn: (locale: Locale) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Resolve a key in the active locale, falling back to base then the raw key. */
  private resolve(key: string, locale: Locale): string | undefined {
    return this.tables[locale]?.[key] ?? this.tables[this.base]?.[key];
  }

  /** Translate a key with optional {placeholder} params. Missing keys return the key itself. */
  t(key: string, params?: Record<string, string | number>): string {
    const raw = this.resolve(key, this.current) ?? key;
    if (!params) return raw;
    return raw.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m));
  }

  /** True if a key exists in the active locale or the base locale. */
  has(key: string): boolean {
    return this.resolve(key, this.current) !== undefined;
  }

  /** Add or override strings for a locale (e.g. a mod/patch). */
  extend(locale: Locale, dict: Dict): void {
    this.tables[locale] = { ...(this.tables[locale] ?? {}), ...dict };
  }
}
