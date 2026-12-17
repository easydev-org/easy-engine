// Generic card-table renderer, driven by the layout solver (layout.ts).
//
// It solves (view + layout) -> positioned items (rect/rotation/z/faceDown/shape) and draws them as
// absolutely-positioned DOM elements in a scaled design box, so any TableLayout (rectangular regions,
// nested zones, free x/y/z placement, fan/stack/grid/row, card faces/backs, shapes) renders without
// per-game UI code. A polished game can still replace this via registerRenderer(id, fn).
//
// DOM-only (browser); layout solving lives in layout.ts (pure, unit-tested).
import type { GameView } from './cardengine/games/module.js';
import type { ActionView } from './presentation.js';
import { solveTable, tableLayoutFor, type SolvedItem, type TableLayout } from './layout.js';

export type Renderer = (root: HTMLElement, view: GameView, send: (msg: Record<string, unknown>) => void) => void;

const renderers = new Map<string, Renderer>();
export function registerRenderer(gameId: string, r: Renderer): void { renderers.set(gameId, r); }
export function unregisterRenderer(gameId: string): void { renderers.delete(gameId); }
export function getRenderer(gameId: string): Renderer | undefined { return renderers.get(gameId); }


/** Map a card's suit+rank/name to a card-face image (./cards/<file>.png), or '' if none matches. */
export function cardImageFor(card: { suit?: string; rank?: string; name?: string }): string {
  const name = String(card.name ?? '');
  const rank = String(card.rank ?? '');
  const suit = String(card.suit ?? '').toLowerCase();
  // jokers
  if (/joker/i.test(name) || /joker/i.test(rank)) return /red|红/i.test(name + rank) ? './cards/red_joker.png' : './cards/black_joker.png';
  if (/大王/.test(name)) return './cards/red_joker.png';
  if (/小王/.test(name)) return './cards/black_joker.png';
  // suit: accept ♠♥♣♦ or words spade/heart/club/diamond or color names red/yellow/green/blue (UNO: no standard face)
  const su = String(card.suit ?? '');
  const suitWord = /[♠]|spade|^s$/i.test(su) ? 'spades' : /[♥]|heart|^h$/i.test(su) ? 'hearts'
    : /[♣]|club|^c$/i.test(su) ? 'clubs' : /[♦]|diamond|^d$/i.test(su) ? 'diamonds' : '';
  if (!suitWord) return '';
  let r = (rank || name).trim().toUpperCase();
  // strip the suit glyph from a combined "A ♠" name
  r = r.replace(/[♠♥♣♦]/g, '').trim();
  const map: Record<string, string> = { 'A': 'ace', 'J': 'jack', 'Q': 'queen', 'K': 'king', '1': 'ace' };
  const word = map[r] ?? (/^(2|3|4|5|6|7|8|9|10)$/.test(r) ? r : '');
  if (!word) return '';
  return `./cards/${word}_of_${suitWord}.png`;
}

/** Tint a face by a colour-name suit (UNO cards: red/yellow/green/blue) — returns null for real suits. */
function colourTint(suit?: string): { bg: string; border: string; fg: string } | null {
  const k = String(suit ?? '').toLowerCase();
  const m: Record<string, { bg: string; border: string; fg: string }> = {
    red: { bg: '#b3261e', border: '#e5534b', fg: '#fff' },
    yellow: { bg: '#b08a00', border: '#e7c21a', fg: '#fff' },
    green: { bg: '#1e7a34', border: '#4caf6c', fg: '#fff' },
    blue: { bg: '#1b4dd8', border: '#5b8cff', fg: '#fff' },
    wild: { bg: '#333', border: '#999', fg: '#fff' },
  };
  return m[k] ?? null;
}

// preload cache (browser) so the image is ready before first paint
const imgCache = new Set<string>();

const esc = (s: string) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
function suitColor(suit?: string): string {
  if (!suit) return '';
  if (/[♥♦]|heart|diamond/i.test(suit)) return '#e5534b';
  if (/[♠♣]|spade|club/i.test(suit)) return '#e6edf3';
  return '';
}

/** Per-root UI state (selection/target) that survives re-renders. */
interface UiState { selected: Set<number>; target: number | null }
const uiState = new WeakMap<HTMLElement, UiState>();
function stateOf(root: HTMLElement): UiState { let s = uiState.get(root); if (!s) { s = { selected: new Set(), target: null }; uiState.set(root, s); } return s; }

/** Draw the solved items into `root` as a scaled design box. */
export function renderGeneric(root: HTMLElement, view: GameView, send: (msg: Record<string, unknown>) => void): void {
  const st = stateOf(root);
  const actions = (view.prompt?.actions ?? []) as (ActionView | { type: string; label: string; needsTarget?: boolean })[];
  const selectAction = actions.find((a) => (a as ActionView).select) as ActionView | undefined;
  const targetAction = actions.find((a) => (a as ActionView).target) as ActionView | undefined;

  const layout: TableLayout = view.layout && (view.layout as unknown as TableLayout).root
    ? (view.layout as unknown as TableLayout)
    : tableLayoutFor(view.game);
  const solved = solveTable(view, layout);
  const D = solved.design;

  root.innerHTML = '';
  const stage = document.createElement('div');
  stage.className = 'table-stage';
  stage.style.setProperty('--design-w', String(D.w));
  stage.style.setProperty('--design-h', String(D.h));

  for (const it of solved.items) {
    const el = document.createElement('div');
    const pct = (v: number) => `${(v * 100).toFixed(3)}%`;
    el.style.left = pct(it.x); el.style.top = pct(it.y); el.style.width = pct(it.w); el.style.height = pct(it.h);
    el.style.zIndex = String(Math.round(it.z * 1000) + 1000);
    if (it.rotate) {
      const pv = it.pivot ?? { x: 0.5, y: 0.5 };
      el.style.transform = `rotate(${it.rotate}deg)`;
      el.style.transformOrigin = `${(pv.x * 100).toFixed(2)}% ${(pv.y * 100).toFixed(2)}%`;
    }
    el.dataset.uid = String(it.uid);
    if (it.seat !== undefined) el.dataset.seat = String(it.seat);
    if (it.zone) el.dataset.zone = it.zone;

    if (it.kind === 'plate') {
      el.className = 'unit plate' + (it.seat === view.you ? ' you' : '');
      const [nm, ...rest] = String(it.text ?? '').split('\n');
      const who = it.seat === view.you ? '（你）' : '';
      el.innerHTML = `<span class="nm">${esc(nm ?? it.name)}${who}</span><span class="st">${esc(rest.join(' · '))}</span>`;
    } else if (it.shape === 'circle') {
      el.className = 'unit shape-circle' + (it.faceDown ? ' back' : '');
      el.innerHTML = `<span class="cname">${esc(it.name)}</span>`;
    } else if (it.shape === 'rect' || it.shape === 'roundRect' || it.shape === 'capsule' || it.shape === 'polygon') {
      el.className = `unit shape-${it.shape}` + (it.faceDown ? ' back' : '');
      el.innerHTML = `<span class="cname">${esc(it.name)}</span>`;
    } else {
      // card
      if (it.faceDown) { el.className = 'unit card back'; }
      else {
        const color = suitColor(it.suit);
        const img = cardImageFor({ suit: it.suit, rank: it.rank, name: it.name });
        if (img) {
          el.className = 'unit card face with-art';
          el.style.backgroundImage = `url("${img}")`;
          el.innerHTML = it.note ? `<b class="note">${esc(it.note)}</b>` : '';
        } else {
          el.className = 'unit card face';
          const tint = colourTint(it.suit);
          if (tint) {
            // UNO-style colour card: the colour IS the tint — show only the value once (no "yellow" text)
            el.classList.add('tinted');
            el.style.backgroundColor = tint.bg; el.style.borderColor = tint.border; el.style.color = tint.fg;
            el.innerHTML = `<span class="cname">${esc(it.name === it.rank ? it.name : it.name)}</span>${it.note ? `<b>${esc(it.note)}</b>` : ''}`;
          } else {
            const corner = it.suit ? `${esc(it.rank ?? it.name)} ${esc(it.suit)}` : esc(it.rank ?? it.name);
            if (color) el.style.setProperty('--suit-color', color);
            el.innerHTML = `<span class="corner"${color ? ` style="color:${color}"` : ''}>${corner}</span><span class="cname">${esc(it.name)}</span>${it.note ? `<b>${esc(it.note)}</b>` : ''}`;
          }
        }
      }
    }
    const selectable = !!selectAction && it.kind === 'card' && it.uid >= 0;
    const targetable = !!targetAction && (targetAction.target?.kind === 'card' || targetAction.target?.kind === 'seat-or-card');
    if (selectable) el.classList.add('selectable');
    if (selectable && st.selected.has(it.uid)) el.classList.add('sel');
    if (targetable) {
      el.classList.add('targetable');
      if (st.target === it.uid) el.classList.add('targeted');
      el.addEventListener('click', (ev) => { ev.stopPropagation(); st.target = it.uid; renderGeneric(root, view, send); });
    } else if (selectable) {
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const s = selectAction!.select!;
        if (s.min === 1 && s.max === 1) { st.selected.clear(); st.selected.add(it.uid); }
        else if (st.selected.has(it.uid)) st.selected.delete(it.uid); else st.selected.add(it.uid);
        renderGeneric(root, view, send);
      });
    }
    stage.appendChild(el);
  }
  root.appendChild(stage);

  // seat target picking: clicking a seat plate selects that seat as the target
  if (targetAction?.target?.kind === 'player' || targetAction?.target?.kind === 'seat-or-card') {
    stage.querySelectorAll<HTMLElement>('.unit.plate[data-seat]').forEach((el) => {
      const seat = Number(el.dataset.seat);
      el.classList.add('targetable');
      if (st.target === seat) el.classList.add('targeted');
      el.addEventListener('click', (ev) => { ev.stopPropagation(); st.target = seat; renderGeneric(root, view, send); });
    });
  }

  // chips + prompt below the stage
  if (view.chips?.length) { const chips = document.createElement('div'); chips.className = 'chips'; chips.textContent = view.chips.join('  ·  '); root.appendChild(chips); }
  if (view.prompt) {
    const p = document.createElement('div'); p.className = 'prompt' + (view.prompt.yours ? ' yours' : '');
    const txt = document.createElement('span'); txt.textContent = view.prompt.text; p.appendChild(txt);
    if (view.prompt.yours) {
      for (const a of actions) {
        const b = document.createElement('button'); b.textContent = a.label;
        b.onclick = () => {
          const msg: Record<string, unknown> = { type: a.type, ...(((a as ActionView).payload) ?? {}) };
          if ((a as ActionView).select) msg.uids = [...st.selected];
          if ((a as ActionView).target) { if (st.target !== null) msg.target = st.target; }
          else if ((a as { needsTarget?: boolean }).needsTarget && st.target !== null) msg.target = st.target;
          send(msg);
          st.selected.clear(); st.target = null;
        };
        p.appendChild(b);
      }
    }
    root.appendChild(p);
  }
  if (view.over) { const o = document.createElement('div'); o.className = 'over'; o.textContent = view.over.text; root.appendChild(o); }
}

/** Draw a view: a registered custom renderer if any, else the generic renderer. */
export function draw(root: HTMLElement, view: GameView, send: (msg: Record<string, unknown>) => void): void {
  const custom = renderers.get(view.game);
  if (custom) custom(root, view, send);
  else renderGeneric(root, view, send);
}

export type { SolvedItem };
