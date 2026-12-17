// THEME PACKS — visual styling for the whole app is DATA (design tokens), loaded separately from logic
// packs. A theme is a JSON object of CSS custom properties. The visual language follows Chogan: warm
// pastel paper, soft surface cards, pill buttons, generous radii, rounded game tiles with per-game
// accent colours. Light is the default; the dark palette is defined in CSS behind data-theme and the
// system prefers-color-scheme.
//   <theme>.json  { id, title, vars: { "--c-bg": "#FBF6EF", ... }, cardBack?: "<svg/html>", accent?: "#E07A5F" }
export interface Theme {
  id: string;
  title: string;
  /** CSS custom properties to set on :root. */
  vars: Record<string, string>;
  /** optional HTML/SVG shown on the back of hidden cards (purely cosmetic). */
  cardBack?: string;
}

/** The built-in default theme — Chogan-like warm pastel light. */
export const DEFAULT_THEME: Theme = {
  id: 'default-light',
  title: '暖纸 (默认)',
  vars: {
    '--c-bg': '#FBF6EF', '--c-bg-tint': '#F4EADD', '--c-surface': '#FFFFFF', '--c-surface-2': '#F7F1E8', '--c-surface-3': '#EFE6D9',
    '--c-line': '#E7DACA', '--c-text': '#2C2620', '--c-text-dim': '#766A5D', '--c-text-faint': '#958878',
    '--c-accent': '#E07A5F', '--c-accent-soft': '#FBE7DF', '--c-accent-ink': '#FFFFFF',
    '--c-good': '#5C9A6B', '--c-good-soft': '#E1F0E4', '--c-warn': '#C8912F', '--c-warn-soft': '#F8EDD6',
    '--c-bad': '#C8574B', '--c-bad-soft': '#FAE3E0', '--c-gold': '#D9A441',
    '--sh-1': '0 1px 2px rgba(78,58,38,.06), 0 2px 6px rgba(78,58,38,.05)',
    '--sh-2': '0 2px 6px rgba(78,58,38,.07), 0 8px 20px rgba(78,58,38,.07)',
    '--sh-3': '0 6px 14px rgba(78,58,38,.09), 0 18px 40px rgba(78,58,38,.10)',
    '--sh-rest': '0 1px 2px rgba(60,40,20,.20), 0 4px 10px rgba(60,40,20,.16)',
    '--sh-lift': '0 1px 2px rgba(60,40,20,.22), 0 3px 8px rgba(60,40,20,.16)',
    '--sh-groove': 'inset 0 1px 3px rgba(60,40,20,.16)',
  },
};

/** Legacy light-paper theme (kept as a downloadable pack; maps the old --bg/--fg names too). */
export const LIGHT_THEME: Theme = {
  id: 'light-paper',
  title: 'Light (paper)',
  vars: {
    '--bg': '#f6f1e7', '--fg': '#2a2622', '--muted': '#7a7168', '--panel': '#fffaf1', '--panel-2': '#efe7d8',
    '--border': '#d8ccb6', '--border-2': '#e4d9c6', '--accent': '#b5651d', '--accent-2': '#8a5a2b',
    '--you': '#2f7d32', '--warn': '#c0451c', '--card': '#fffdf7', '--card-border': '#cbbfa8',
    '--c-bg': '#f6f1e7', '--c-bg-tint': '#efe6d5', '--c-surface': '#fffaf1', '--c-surface-2': '#f1e8d8', '--c-surface-3': '#e6dac4',
    '--c-line': '#d8ccb6', '--c-text': '#2a2622', '--c-text-dim': '#7a7168', '--c-text-faint': '#a3957f',
    '--c-accent': '#b5651d', '--c-accent-soft': '#f6e2cf', '--c-accent-ink': '#fffaf1',
    '--c-good': '#2f7d32', '--c-good-soft': '#dfeedf', '--c-warn': '#c0451c', '--c-warn-soft': '#f9e3d6',
    '--c-bad': '#b33a2e', '--c-bad-soft': '#f8dfd9', '--c-gold': '#c99a3a',
  },
  cardBack: '<svg viewBox="0 0 40 56"><rect width="40" height="56" rx="4" fill="#b5651d"/><rect x="4" y="4" width="32" height="48" rx="3" fill="none" stroke="#fffaf1" stroke-width="1.5"/></svg>',
};

/** Extra colour palettes (Chogan-style menu palettes): swap only the neutral tokens. */
export const PALETTE_THEMES: Theme[] = [
  { id: 'slate', title: '石板 Slate', vars: { '--c-bg': '#F2F5F8', '--c-bg-tint': '#E6ECF2', '--c-surface': '#FFFFFF', '--c-surface-2': '#F0F3F7', '--c-surface-3': '#E3E9F0', '--c-line': '#D3DCE6', '--c-text': '#1E2630', '--c-text-dim': '#566273', '--c-text-faint': '#7D8896' } },
  { id: 'forest', title: '森林 Forest', vars: { '--c-bg': '#F1F5EE', '--c-bg-tint': '#E4ECDF', '--c-surface': '#FFFFFF', '--c-surface-2': '#EEF3EA', '--c-surface-3': '#E1EADB', '--c-line': '#CFDCC8', '--c-text': '#1F2A1F', '--c-text-dim': '#556654', '--c-text-faint': '#7A8A78' } },
  { id: 'rose', title: '玫瑰 Rose', vars: { '--c-bg': '#FBF2F4', '--c-bg-tint': '#F4E3E8', '--c-surface': '#FFFFFF', '--c-surface-2': '#F9EEF1', '--c-surface-3': '#F0E0E6', '--c-line': '#E8D3DB', '--c-text': '#2E2026', '--c-text-dim': '#735C66', '--c-text-faint': '#9A8590' } },
];

export const BUILTIN_THEMES: Theme[] = [DEFAULT_THEME, LIGHT_THEME, ...PALETTE_THEMES];

/** Apply a theme to a document root (browser). No-op-safe in Node (returns the var map it would set). */
export function applyTheme(theme: Theme, root?: HTMLElement): Record<string, string> {
  const el = root ?? (typeof document !== 'undefined' ? document.documentElement : undefined);
  if (el && el.style) for (const [k, v] of Object.entries(theme.vars)) el.style.setProperty(k, v);
  return theme.vars;
}

/** Parse + validate a downloaded theme pack (throws on obviously invalid data). */
export function parseTheme(json: string): Theme {
  const t = JSON.parse(json);
  if (!t || typeof t.id !== 'string' || typeof t.title !== 'string' || typeof t.vars !== 'object') {
    throw new Error('invalid theme pack: needs { id, title, vars }');
  }
  for (const [k, v] of Object.entries(t.vars)) if (typeof k !== 'string' || !k.startsWith('--') || typeof v !== 'string') throw new Error('theme vars must be CSS custom properties (--name: string)');
  return { id: t.id, title: t.title, vars: t.vars, ...(t.cardBack ? { cardBack: String(t.cardBack) } : {}) };
}

/** Serialize a theme (for shipping as <id>.theme.json). */
export function serializeTheme(t: Theme): string { return JSON.stringify({ id: t.id, title: t.title, vars: t.vars, ...(t.cardBack ? { cardBack: t.cardBack } : {}) }, null, 2); }
