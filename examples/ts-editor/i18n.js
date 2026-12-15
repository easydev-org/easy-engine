// Minimal i18n: typed string tables with locale fallback and {placeholder} interpolation. Pure and
// testable; a game asks t('key', {n}) and gets the string in the active locale (falling back to the base
// locale, then the raw key). Locale can be switched at runtime (language toggle).
export class I18n {
    tables;
    base;
    current;
    listeners = new Set();
    rtl;
    constructor(opts) {
        this.tables = opts.tables;
        this.base = opts.base;
        this.current = opts.initial && opts.tables[opts.initial] ? opts.initial : opts.base;
        this.rtl = new Set(opts.rtl ?? ['ar', 'he', 'fa', 'ur']);
    }
    /** Writing direction of the active locale: 'rtl' for RTL locales, else 'ltr'. */
    get direction() { return this.rtl.has(this.current) ? 'rtl' : 'ltr'; }
    /** True if the active locale is right-to-left. */
    get isRTL() { return this.direction === 'rtl'; }
    get locale() { return this.current; }
    get locales() { return Object.keys(this.tables); }
    /** Switch locale; returns false if unknown. Notifies onChange listeners. */
    setLocale(locale) {
        if (!this.tables[locale])
            return false;
        if (locale === this.current)
            return true;
        this.current = locale;
        for (const fn of this.listeners)
            fn(locale);
        return true;
    }
    /** Register a listener for locale changes; returns an unsubscribe function. */
    onChange(fn) {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }
    /** Resolve a key in the active locale, falling back to base then the raw key. */
    resolve(key, locale) {
        return this.tables[locale]?.[key] ?? this.tables[this.base]?.[key];
    }
    /** Translate a key with optional {placeholder} params. Missing keys return the key itself. */
    t(key, params) {
        const raw = this.resolve(key, this.current) ?? key;
        if (!params)
            return raw;
        return raw.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m));
    }
    /** True if a key exists in the active locale or the base locale. */
    has(key) {
        return this.resolve(key, this.current) !== undefined;
    }
    /** Add or override strings for a locale (e.g. a mod/patch). */
    extend(locale, dict) {
        this.tables[locale] = { ...(this.tables[locale] ?? {}), ...dict };
    }
}
//# sourceMappingURL=i18n.js.map