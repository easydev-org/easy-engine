// GAME META — presentation metadata shared by the shell (library tiles) and the game page (accent colour,
// icon, title). Visual style follows Chogan: each game has its own accent colour + soft tint and a rounded
// square SVG icon tile. Categories group the library (棋类 / 卡牌).
export type GameCategory = 'board' | 'cards';
export interface GameMeta {
  id: string; title: string; en: string; blurb: string;
  cat: GameCategory; minSeats: number; maxSeats: number;
  /** accent colour and its soft tint (used for the tile and in-game highlights) */
  color: string; soft: string;
  /** inline SVG icon (96×96 viewBox, transparent background — the tile supplies the soft rounded bg) */
  icon: string;
}

const P = (d: string, extra = '') => `<path d="${d}" ${extra}/>`;

export const GAME_META: GameMeta[] = [
  { id: 'chess', title: '国际象棋', en: 'Chess', blurb: '完整规则：王车易位、吃过路兵、升变', cat: 'board', minSeats: 2, maxSeats: 2, color: '#5A6B7B', soft: '#E3E8ED',
    icon: `<g transform="translate(14 22)"><rect x="9" y="42" width="46" height="12" rx="4" fill="#5A6B7B"/><path d="M16 42h32l-4-10c7-4 9-13 4-19-4-5-11-4-14 3-3-7-10-8-14-3-5 6-3 15 4 19z" fill="#5A6B7B"/><circle cx="32" cy="12" r="5" fill="#E3E8ED" stroke="#5A6B7B" stroke-width="3"/></g><g transform="translate(54 32)"><rect x="5" y="32" width="26" height="10" rx="3" fill="#2F3A44"/><path d="M9 32h18l-2-8c4-3 5-8 2-12-3-3-7-2-9 2-2-4-6-5-9-2-3 4-2 9 2 12z" fill="#2F3A44"/></g>` },
  { id: 'xiangqi', title: '中国象棋', en: 'Xiangqi', blurb: '九宫、河界、炮架、将帅照面', cat: 'board', minSeats: 2, maxSeats: 2, color: '#7C2D12', soft: '#F6E7DC',
    icon: `<g fill="none" stroke="#7C2D12" stroke-width="2" opacity=".35"><rect x="16" y="16" width="64" height="64" rx="8"/><path d="M16 37h64M16 59h64M37 16v64M59 16v64M27 16v64M49 16v64M70 16v64M16 27h64M16 48h64M16 70h64"/></g><circle cx="37" cy="37" r="11" fill="#F6E7DC" stroke="#7C2D12" stroke-width="3"/><text x="37" y="42" text-anchor="middle" font-size="14" font-weight="800" fill="#7C2D12" font-family="system-ui,sans-serif">帥</text><circle cx="59" cy="59" r="11" fill="#F6E7DC" stroke="#2B2622" stroke-width="3"/><text x="59" y="64" text-anchor="middle" font-size="14" font-weight="800" fill="#2B2622" font-family="system-ui,sans-serif">將</text>` },
  { id: 'gomoku', title: '五子棋', en: 'Gomoku', blurb: '15×15 落子，五连获胜', cat: 'board', minSeats: 2, maxSeats: 2, color: '#C45C26', soft: '#F5E6D3',
    icon: `<rect x="12" y="12" width="72" height="72" rx="10" fill="#F5E6D3"/><g stroke="#C45C26" stroke-width="1.6" opacity=".45"><path d="M24 18v60M38 18v60M52 18v60M66 18v60M72 24h-60M72 38h-60M72 52h-60M72 66h-60"/></g><circle cx="38" cy="38" r="8" fill="#2B2622"/><circle cx="52" cy="52" r="8" fill="#FFFDF7" stroke="#C45C26" stroke-width="2"/><circle cx="52" cy="38" r="8" fill="#2B2622"/><circle cx="66" cy="52" r="8" fill="#2B2622"/>` },
  { id: 'reversi', title: '黑白棋', en: 'Reversi', blurb: '夹住并翻转对手的棋子', cat: 'board', minSeats: 2, maxSeats: 2, color: '#2F8F6B', soft: '#DDEFE7',
    icon: `<rect x="12" y="12" width="72" height="72" rx="10" fill="#2F8F6B"/><circle cx="32" cy="32" r="11" fill="#FFFDF7"/><circle cx="32" cy="32" r="4" fill="#2F8F6B"/><circle cx="64" cy="32" r="11" fill="#1B2622"/><circle cx="32" cy="64" r="11" fill="#1B2622"/><circle cx="64" cy="64" r="11" fill="#FFFDF7"/><circle cx="64" cy="64" r="4" fill="#2F8F6B"/>` },
  { id: 'connect4', title: '四子棋', en: 'Connect Four', blurb: '落子到底部空位，四连获胜', cat: 'board', minSeats: 2, maxSeats: 2, color: '#703080', soft: '#F0E2F3',
    icon: `<rect x="12" y="16" width="72" height="64" rx="12" fill="#703080"/><g fill="#F0E2F3"><circle cx="28" cy="32" r="7"/><circle cx="44" cy="32" r="7"/><circle cx="60" cy="32" r="7"/><circle cx="76" cy="32" r="7" opacity=".0"/><circle cx="28" cy="48" r="7"/><circle cx="44" cy="48" r="7"/><circle cx="60" cy="48" r="7"/><circle cx="28" cy="64" r="7"/><circle cx="44" cy="64" r="7"/><circle cx="60" cy="64" r="7"/></g><circle cx="60" cy="32" r="7" fill="#F2C14E"/><circle cx="44" cy="48" r="7" fill="#F2C14E"/><circle cx="60" cy="48" r="7" fill="#F2C14E"/><circle cx="60" cy="64" r="7" fill="#F2C14E"/>` },
  { id: 'blackjack', title: '21点', en: 'Blackjack', blurb: '接近 21 点，击败庄家', cat: 'cards', minSeats: 1, maxSeats: 4, color: '#2E7D5B', soft: '#DDEEE5',
    icon: `<rect x="30" y="18" width="40" height="54" rx="8" fill="#DDEEE5" stroke="#2E7D5B" stroke-width="3" transform="rotate(-10 50 45)"/><rect x="34" y="24" width="40" height="54" rx="8" fill="#FFFDF7" stroke="#2E7D5B" stroke-width="3" transform="rotate(6 54 51)"/><text x="52" y="52" text-anchor="middle" font-size="18" font-weight="800" fill="#2E7D5B" transform="rotate(6 54 51)" font-family="system-ui,sans-serif">21</text>` },
  { id: 'uno', title: 'UNO', en: 'UNO', blurb: '同色或同数字，先出完获胜', cat: 'cards', minSeats: 2, maxSeats: 6, color: '#C0392B', soft: '#F8E1DE',
    icon: `<g transform="rotate(-12 48 50)"><rect x="22" y="20" width="38" height="54" rx="8" fill="#3B82C4"/></g><g transform="rotate(8 52 48)"><rect x="40" y="22" width="38" height="54" rx="8" fill="#F2C14E"/></g><g transform="rotate(-2 46 48)"><rect x="30" y="24" width="38" height="54" rx="8" fill="#C0392B" stroke="#FFFDF7" stroke-width="3"/><ellipse cx="49" cy="51" rx="12" ry="17" transform="rotate(-20 49 51)" fill="#F8E1DE"/></g>` },
  { id: 'doudizhu', title: '斗地主', en: 'Dou Dizhu', blurb: '叫地主，出完手牌', cat: 'cards', minSeats: 3, maxSeats: 3, color: '#B45309', soft: '#F7E7D2',
    icon: `<g transform="rotate(-14 42 48)"><rect x="18" y="22" width="34" height="50" rx="7" fill="#F7E7D2" stroke="#B45309" stroke-width="2.5"/></g><g><rect x="30" y="24" width="34" height="50" rx="7" fill="#FFFDF7" stroke="#B45309" stroke-width="2.5"/><text x="47" y="55" text-anchor="middle" font-size="20" font-weight="800" fill="#B45309" font-family="system-ui,sans-serif">王</text></g><g transform="rotate(14 62 48)"><rect x="46" y="22" width="34" height="50" rx="7" fill="#F7E7D2" stroke="#B45309" stroke-width="2.5"/></g>` },
  { id: 'holdem', title: '德州扑克', en: "Texas Hold'em", blurb: '底牌 + 公共牌，下注博弈', cat: 'cards', minSeats: 2, maxSeats: 6, color: '#0F766E', soft: '#D9EFEC',
    icon: `<circle cx="48" cy="48" r="34" fill="#0F766E"/><circle cx="48" cy="48" r="26" fill="none" stroke="#D9EFEC" stroke-width="2" stroke-dasharray="4 4"/><text x="48" y="57" text-anchor="middle" font-size="26" font-weight="800" fill="#D9EFEC" font-family="system-ui,sans-serif">A</text><path d="M48 16l5 8-5 8-5-8z" fill="#D9EFEC"/>` },
  { id: 'gofish', title: '钓鱼', en: 'Go Fish', blurb: '向对手要牌，凑齐四张', cat: 'cards', minSeats: 2, maxSeats: 4, color: '#2563EB', soft: '#DDE8FB',
    icon: `<path d="M16 50c10-16 28-22 44-16 6 2 12 6 18 10-6 8-16 18-30 22-12 3-24 0-32-8z" fill="#2563EB"/><path d="M78 44l10-12v30z" fill="#2563EB"/><circle cx="34" cy="46" r="3.5" fill="#DDE8FB"/><path d="M44 30c6-6 14-8 20-6-2 6-8 10-14 12z" fill="#7FA8F5"/>` },
  { id: 'loveletter', title: '情书', en: 'Love Letter', blurb: '推理与淘汰，留到最后', cat: 'cards', minSeats: 2, maxSeats: 2, color: '#BE185D', soft: '#FBE0EC',
    icon: `<rect x="20" y="24" width="56" height="44" rx="8" fill="#FBE0EC" stroke="#BE185D" stroke-width="3"/><path d="M30 34h36v10c0 10-8 16-18 16s-18-6-18-16z" fill="#BE185D"/><path d="M48 50c-4-4-10-4-10 0 0 5 10 9 10 9s10-4 10-9c0-4-6-4-10 0z" fill="#FBE0EC"/>` },
  { id: 'sanguosha', title: '三国杀', en: 'Sanguosha', blurb: '身份、武将、装备与锦囊', cat: 'cards', minSeats: 4, maxSeats: 4, color: '#991B1B', soft: '#F8E0DE',
    icon: `<path d="M48 14l26 10v20c0 18-12 30-26 38-14-8-26-20-26-38V24z" fill="#991B1B"/><text x="48" y="55" text-anchor="middle" font-size="24" font-weight="800" fill="#F8E0DE" font-family="system-ui,sans-serif">杀</text>` },
  { id: 'werewolf', title: '狼人杀', en: 'Werewolf', blurb: '夜晚行动，白天投票', cat: 'cards', minSeats: 6, maxSeats: 6, color: '#4338CA', soft: '#E1DFFA',
    icon: `<circle cx="48" cy="46" r="24" fill="#E1DFFA"/><path d="M22 30l10 6-4 10-12-8zM52 36l4-10 12 8-4 10z" fill="#4338CA"/><ellipse cx="48" cy="48" rx="24" ry="20" fill="#4338CA"/><circle cx="39" cy="46" r="4" fill="#F2C14E"/><circle cx="57" cy="46" r="4" fill="#F2C14E"/><path d="M40 58q8 6 16 0" fill="none" stroke="#E1DFFA" stroke-width="3" stroke-linecap="round"/><circle cx="48" cy="18" r="6" fill="#F2C14E"/>` },
  { id: 'hearthstone', title: '炉石传说', en: 'Hearthstone', blurb: '随从、法术、英雄能力', cat: 'cards', minSeats: 2, maxSeats: 2, color: '#92400E', soft: '#F6E5CC',
    icon: `<path d="M48 12l10 18 20-4-8 18 14 14-20 6-2 20-14-12-14 12-2-20-20-6 14-14-8-18 20 4z" fill="#92400E"/><circle cx="48" cy="48" r="14" fill="#F6E5CC"/><path d="M48 30l6 12h-12zM48 66l-6-12h12z" fill="#92400E"/>` },
  { id: 'autochess', title: '自走棋', en: 'Auto Chess', blurb: '买棋子、合成、自动对战', cat: 'cards', minSeats: 2, maxSeats: 4, color: '#4D7C0F', soft: '#E4F0D4',
    icon: `<rect x="14" y="56" width="68" height="16" rx="6" fill="#4D7C0F"/><circle cx="32" cy="40" r="10" fill="#4D7C0F"/><circle cx="32" cy="40" r="4" fill="#E4F0D4"/><rect x="42" y="30" width="14" height="18" rx="4" fill="#4D7C0F"/><circle cx="64" cy="34" r="10" fill="#4D7C0F"/><path d="M64 22l4-8 4 8z" fill="#4D7C0F"/>` },
];

export const GAME_META_BY_ID: Record<string, GameMeta> = Object.fromEntries(GAME_META.map((g) => [g.id, g]));
export const CATEGORY_LABEL: Record<GameCategory | 'all', string> = { all: '全部', board: '棋类', cards: '卡牌' };
export function metaFor(id: string, fallback?: { title?: string; minSeats?: number; maxSeats?: number }): GameMeta {
  return GAME_META_BY_ID[id] ?? {
    id, title: fallback?.title ?? id, en: id, blurb: '', cat: 'cards', minSeats: fallback?.minSeats ?? 2, maxSeats: fallback?.maxSeats ?? 4,
    color: '#E07A5F', soft: '#FBE7DF',
    icon: `<rect x="22" y="22" width="52" height="52" rx="14" fill="#E07A5F" opacity=".85"/><circle cx="48" cy="48" r="12" fill="#FFFDF7"/>`,
  };
}

/** Wrap an icon fragment in a 96×96 SVG element for HTML insertion. */
export function iconSvg(fragment: string): string {
  return `<svg viewBox="0 0 96 96" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${fragment}</svg>`;
}
