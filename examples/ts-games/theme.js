/** The built-in default theme — matches the current games-ui look. */
export const DEFAULT_THEME = {
    id: 'default-dark',
    title: 'Default (dark)',
    vars: {
        '--bg': '#0b0f14', '--fg': '#e6edf3', '--muted': '#8b98a8', '--panel': '#111823', '--panel-2': '#0d1117',
        '--border': '#26303c', '--border-2': '#1c2530', '--accent': '#1f6feb', '--accent-2': '#9ec5ff',
        '--you': '#7ee787', '--warn': '#f0883e', '--card': '#18222e', '--card-border': '#33414f',
    },
};
/** A light theme to prove skinning is data-driven. */
export const LIGHT_THEME = {
    id: 'light-paper',
    title: 'Light (paper)',
    vars: {
        '--bg': '#f6f1e7', '--fg': '#2a2622', '--muted': '#7a7168', '--panel': '#fffaf1', '--panel-2': '#efe7d8',
        '--border': '#d8ccb6', '--border-2': '#e4d9c6', '--accent': '#b5651d', '--accent-2': '#8a5a2b',
        '--you': '#2f7d32', '--warn': '#c0451c', '--card': '#fffdf7', '--card-border': '#cbbfa8',
    },
    cardBack: '<svg viewBox="0 0 40 56"><rect width="40" height="56" rx="4" fill="#b5651d"/><rect x="4" y="4" width="32" height="48" rx="3" fill="none" stroke="#fffaf1" stroke-width="1.5"/></svg>',
};
export const BUILTIN_THEMES = [DEFAULT_THEME, LIGHT_THEME];
/** Apply a theme to a document root (browser). No-op-safe in Node (returns the var map it would set). */
export function applyTheme(theme, root) {
    const el = root ?? (typeof document !== 'undefined' ? document.documentElement : undefined);
    if (el && el.style)
        for (const [k, v] of Object.entries(theme.vars))
            el.style.setProperty(k, v);
    return theme.vars;
}
/** Parse + validate a downloaded theme pack (throws on obviously invalid data). */
export function parseTheme(json) {
    const t = JSON.parse(json);
    if (!t || typeof t.id !== 'string' || typeof t.title !== 'string' || typeof t.vars !== 'object') {
        throw new Error('invalid theme pack: needs { id, title, vars }');
    }
    for (const [k, v] of Object.entries(t.vars))
        if (typeof k !== 'string' || !k.startsWith('--') || typeof v !== 'string')
            throw new Error('theme vars must be CSS custom properties (--name: string)');
    return { id: t.id, title: t.title, vars: t.vars, ...(t.cardBack ? { cardBack: String(t.cardBack) } : {}) };
}
/** Serialize a theme (for shipping as <id>.theme.json). */
export function serializeTheme(t) { return JSON.stringify({ id: t.id, title: t.title, vars: t.vars, ...(t.cardBack ? { cardBack: t.cardBack } : {}) }, null, 2); }
//# sourceMappingURL=theme.js.map