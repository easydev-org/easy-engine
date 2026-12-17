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
/** Optional rendering backend (e.g. PixiJS). When set, it receives the solved table and draws the stage
 *  in the background; the DOM items stay as transparent hit-areas so input/targeting/menus are unchanged. */
type SizedBox = (stageEl: HTMLElement, solved: ReturnType<typeof solveTable>) => void;
let pixiBackend: SizedBox | null = null;
export function setPixiBackend(fn: SizedBox | null): void { pixiBackend = fn; }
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
interface UiState { selected: Set<number>; target: number | null; hover: number | null; activeAction: string | null }
const uiState = new WeakMap<HTMLElement, UiState>();
function stateOf(root: HTMLElement): UiState { let s = uiState.get(root); if (!s) { s = { selected: new Set(), target: null, hover: null, activeAction: null }; uiState.set(root, s); } return s; }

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
  if (pixiBackend) { stage.classList.add('pixi-mode'); pixiBackend(stage, solved); }
  stage.style.setProperty('--design-w', String(D.w));
  stage.style.setProperty('--design-h', String(D.h));

  // static board grids (lines/dots) drawn as one SVG behind all items
  if (solved.grids && solved.grids.length && !pixiBackend) {
    const NS = 'http://www.w3.org/2000/svg';
    const gs = document.createElementNS(NS, 'svg');
    gs.setAttribute('class', 'grid-layer');
    gs.setAttribute('viewBox', '0 0 100 100');
    gs.setAttribute('preserveAspectRatio', 'none');
    gs.style.zIndex = '900';
    for (const g of solved.grids) {
      if (g.kind === 'line') {
        const ln = document.createElementNS(NS, 'line');
        ln.setAttribute('x1', String(g.x1 * 100)); ln.setAttribute('y1', String(g.y1 * 100));
        ln.setAttribute('x2', String(g.x2 * 100)); ln.setAttribute('y2', String(g.y2 * 100));
        ln.setAttribute('class', 'grid-line'); ln.setAttribute('vector-effect', 'non-scaling-stroke');
        gs.appendChild(ln);
      } else {
        const c = document.createElementNS(NS, 'circle');
        c.setAttribute('cx', String(g.x1 * 100)); c.setAttribute('cy', String(g.y1 * 100));
        c.setAttribute('r', '0.22'); c.setAttribute('class', 'grid-dot'); c.setAttribute('vector-effect', 'non-scaling-stroke');
        gs.appendChild(c);
      }
    }
    stage.appendChild(gs);
  }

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
    } else if (it.kind === 'cell') {
      // interactive board cell (may be EMPTY) — view-only proxy; uid targets a slot
      el.className = 'unit cell' + (it.data && (it.data as { occupied?: number }).occupied !== undefined ? ' occupied' : '');
      const hint = it.data && (it.data as { hint?: string }).hint;
      if (hint) el.classList.add('hint-' + hint);
      el.innerHTML = '';
    } else if (it.shape === 'circle') {
      el.className = 'unit shape-circle' + (it.faceDown ? ' back' : '');
      if (it.glyph || it.color) {
        if (it.color) el.dataset.color = it.color;
        if (it.color) el.classList.add('piece-' + String(it.color));
        el.innerHTML = `<span class="cname">${esc(it.glyph ?? it.name)}</span>`;
      } else el.innerHTML = `<span class="cname">${esc(it.name)}</span>`;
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
    const selChoices = (selectAction as ActionView | undefined)?.choices;
    const isObject = it.kind === 'card' || it.kind === 'cell';
    const selectable = !!selectAction && isObject && it.uid >= 0 && (!selChoices || selChoices.includes(it.uid));
    const tgtKind = targetAction?.target?.kind;
    const tgtTargets = targetAction?.target?.targets;
    const kindMatches = tgtKind === 'card' || tgtKind === 'seat-or-card' ? it.kind === 'card'
      : tgtKind === 'slot' ? it.kind === 'cell' : false;
    const targetable = !!targetAction && kindMatches && (!tgtTargets || tgtTargets.includes(it.uid));
    if (selectable) el.classList.add('selectable');
    if (selectable && st.selected.has(it.uid)) el.classList.add('sel');
    if (it.data && (it.data as { selected?: boolean }).selected) el.classList.add('sel');
    if (targetable) {
      el.classList.add('targetable');
      if (st.target === it.uid) el.classList.add('targeted');
      el.addEventListener('click', (ev) => { ev.stopPropagation(); st.target = it.uid; renderGeneric(root, view, send); });
    } else if (selectable) {
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if ((selectAction as ActionView).immediate) { fire(selectAction!, it.uid); return; }
        const s = selectAction!.select!;
        if (s.min === 1 && s.max === 1) { st.selected.clear(); st.selected.add(it.uid); }
        else if (st.selected.has(it.uid)) st.selected.delete(it.uid); else st.selected.add(it.uid);
        renderGeneric(root, view, send);
      });
    }
    if (pixiBackend && it.kind !== 'plate' && it.kind !== 'cell') el.classList.add('pixi-ghost');
    stage.appendChild(el);
  }
  root.appendChild(stage);

  // ---- Hearthstone-style interaction: hover a card -> action buttons appear; pick an action ->
  //      a red dashed arrow follows the pointer to pick a target; click target to fire. ----
  const hoverMenu = document.createElement('div'); hoverMenu.className = 'hover-menu hidden'; root.appendChild(hoverMenu);
  const arrowSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  arrowSvg.setAttribute('class', 'target-arrow hidden'); arrowSvg.setAttribute('viewBox', '0 0 100 100'); arrowSvg.setAttribute('preserveAspectRatio', 'none');
  const arrowLine = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  arrowLine.setAttribute('x1', '0'); arrowLine.setAttribute('y1', '0'); arrowLine.setAttribute('x2', '100'); arrowLine.setAttribute('y2', '100');
  arrowLine.setAttribute('stroke', '#e5484d'); arrowLine.setAttribute('stroke-width', '1.2'); arrowLine.setAttribute('stroke-dasharray', '3 2'); arrowLine.setAttribute('vector-effect', 'non-scaling-stroke');
  const arrowHead = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); arrowHead.setAttribute('r', '0'); arrowHead.setAttribute('fill', '#e5484d');
  arrowSvg.appendChild(arrowLine); arrowSvg.appendChild(arrowHead);
  stage.appendChild(arrowSvg);

  const activeA = st.activeAction ? actions.find((a) => a.type === st.activeAction) as ActionView | undefined : undefined;
  const stageRect = () => stage.getBoundingClientRect();
  const toStagePct = (clientX: number, clientY: number) => { const r = stageRect(); return { x: ((clientX - r.left) / r.width) * 100, y: ((clientY - r.top) / r.height) * 100 }; };

  const showArrow = (fromX: number, fromY: number, toX: number, toY: number) => {
    const a = toStagePct(fromX, fromY), b = toStagePct(toX, toY);
    arrowLine.setAttribute('x1', String(a.x)); arrowLine.setAttribute('y1', String(a.y));
    arrowLine.setAttribute('x2', String(b.x)); arrowLine.setAttribute('y2', String(b.y));
    arrowHead.setAttribute('cx', String(b.x)); arrowHead.setAttribute('cy', String(b.y)); arrowHead.setAttribute('r', '0.8');
    arrowSvg.classList.remove('hidden');
  };
  const hideArrow = () => arrowSvg.classList.add('hidden');

  // slot target picking: clicks must reach the CELL under a piece (chess/xiangqi destinations may be
  // occupied by an enemy) — pieces become click-through while choosing a slot destination
  if (targetAction?.target?.kind === 'slot') {
    stage.querySelectorAll<HTMLElement>('.unit:not(.cell):not(.plate)').forEach((el) => { el.style.pointerEvents = 'none'; });
  }
  // seat target picking: clicking a seat plate selects that seat as the target
  if (targetAction?.target?.kind === 'player' || targetAction?.target?.kind === 'seat-or-card') {
    const legalSeats = targetAction.target?.targets ?? targetAction.target?.seats;
    stage.querySelectorAll<HTMLElement>('.unit.plate[data-seat]').forEach((el) => {
      const seat = Number(el.dataset.seat);
      if (legalSeats && !legalSeats.includes(seat)) return; // not a legal target for this action
      el.classList.add('targetable');
      if (st.target === seat) el.classList.add('targeted');
      el.addEventListener('click', (ev) => { ev.stopPropagation(); st.target = seat; renderGeneric(root, view, send); });
    });
  }

  // chips below the stage
  if (view.chips?.length) { const chips = document.createElement('div'); chips.className = 'chips'; chips.textContent = view.chips.join('  ·  '); root.appendChild(chips); }
  // Actions are NOT a permanent bottom bar: they float next to the selected card (Hearthstone-style).
  // A plain prompt text is still shown in the chips-free header if the game has no clickable card actions.
  // active action: hover a card -> show that action's buttons; pick target with a dashed arrow
  const promptBar = root.querySelector('.prompt') as HTMLElement | null;
  // ---- Floating action menu (Hearthstone-style): shown next to the SELECTED card (or the hovered card
  // for a plain hover) with the actions that can be taken with it. No permanent bottom bar. ----
  const menuFor = (): { uid: number; a: ActionView | { type: string; label: string; needsTarget?: boolean } }[] => {
    const out: { uid: number; a: ActionView | { type: string; label: string; needsTarget?: boolean } }[] = [];
    const selUids = [...st.selected];
    for (const a of actions) {
      const sel = (a as ActionView).select;
      if (!sel) continue;
      if (st.selected.size === 0) { if (sel.min === 0) out.push({ uid: -2, a }); continue; } // optional select (e.g. draw/pass)
      for (const u of selUids) if (!(a as ActionView).choices || (a as ActionView).choices!.includes(u)) out.push({ uid: u, a });
    }
    // select-less actions (bid/end/pass/refresh/ready) stay visible as small chips
    for (const a of actions) if (!(a as ActionView).select && !(a as ActionView).target) out.push({ uid: -2, a });
    return out;
  };
  {
    const items = menuFor();
    // position next to the selected card if any, else above the stage
    let anchor: HTMLElement | null = null;
    if (st.selected.size) anchor = stage.querySelector(`.unit[data-uid="${[...st.selected][0]}"]`) as HTMLElement | null;
    if (st.hover !== null && !anchor) anchor = stage.querySelector(`.unit[data-uid="${st.hover}"]`) as HTMLElement | null;
    // sequential multi-step chain: every step after the first can be retracted (undo -> game re-issues prev step)
    if (view.prompt?.chain && view.prompt.chain.step > 1) {
      hoverMenu.classList.remove('hidden');
      hoverMenu.innerHTML = '';
      const info = document.createElement('span'); info.className = 'muted'; info.textContent = `第 ${view.prompt.chain.step}/${view.prompt.chain.total} 步`;
      hoverMenu.appendChild(info);
      const cancel = document.createElement('button'); cancel.textContent = '撤回上一步';
      cancel.onclick = (ev) => { ev.stopPropagation(); send({ type: 'undo' }); };
      hoverMenu.appendChild(cancel);
    } else if (items.length) {
      hoverMenu.classList.remove('hidden');
      hoverMenu.innerHTML = '';
      // UNO-style wild card: playing it requires choosing the new active colour — show colour buttons
      // instead of the plain "play" button (sends the action with payload {color}).
      const selItem = st.selected.size ? solved.items.find((it) => it.uid === [...st.selected][0]) : undefined;
      const isWild = !!selItem && /wild/i.test(String(selItem.suit ?? '') + ' ' + String(selItem.name ?? ''));
      for (const { a } of items) {
        const isPlay = !!(a as ActionView).select && isWild && a.type === 'play';
        if (isPlay) {
          for (const [col, label] of [['red', '红'], ['yellow', '黄'], ['green', '绿'], ['blue', '蓝']] as const) {
            const b = document.createElement('button'); b.textContent = label; b.dataset.color = col;
            b.onclick = (ev) => { ev.stopPropagation(); fire(a, undefined, { color: col }); };
            hoverMenu.appendChild(b);
          }
          continue;
        }
        const b = document.createElement('button'); b.textContent = a.label;
        b.onclick = (ev) => {
          ev.stopPropagation();
          const wantsTarget = !!(a as ActionView).target || !!(a as { needsTarget?: boolean }).needsTarget;
          if (wantsTarget) { st.activeAction = st.activeAction === a.type ? null : a.type; renderGeneric(root, view, send); return; }
          fire(a);
        };
        hoverMenu.appendChild(b);
      }
      const rct = stageRect();
      if (anchor) {
        const cr = anchor.getBoundingClientRect();
        hoverMenu.style.left = `${Math.min(Math.max(0, cr.left - rct.left), rct.width - 140)}px`;
        hoverMenu.style.top = `${Math.max(0, cr.top - rct.top - 46)}px`;
      } else {
        hoverMenu.style.left = '8px'; hoverMenu.style.top = '8px';
      }
    }
  }
  function fire(a: ActionView | { type: string; label: string; needsTarget?: boolean }, uid?: number, extra?: Record<string, unknown>): void {
    const msg: Record<string, unknown> = { type: a.type, ...(((a as ActionView).payload) ?? {}) };
    if ((a as ActionView).select) {
      if (uid !== undefined) { st.selected.clear(); st.selected.add(uid); }
      const ids = [...st.selected];
      // Games differ: multi-select games (doudizhu) read `uids`; single-card games (uno/gofish/loveletter/
      // autochess) read `uid` (and some read the card's own fields, e.g. gofish's `rank`). Send both.
      msg.uids = ids;
      if (ids.length >= 1) {
        msg.uid = ids[0];
        const item = solved.items.find((it) => it.uid === ids[0]);
        if (item?.rank !== undefined) msg.rank = item.rank;
      }
    }
    if (st.target !== null && ((a as ActionView).target || (a as { needsTarget?: boolean }).needsTarget)) msg.target = st.target;
    if (extra) Object.assign(msg, extra);
    send(msg);
    st.selected.clear(); st.target = null; st.activeAction = null; st.hover = null; hideArrow();
  }
  // If an action with a target is active: arrows follow pointer and clicking a valid target fires the action.
  if (activeA && (activeA.target || (activeA as { needsTarget?: boolean }).needsTarget)) {
    const from = activeA.select && st.selected.size ? (stage.querySelector(`.unit[data-uid="${[...st.selected][0]}"].sel`) as HTMLElement | null) : null;
    const startRect = from ? from.getBoundingClientRect() : stageRect();
    const fromX = from ? startRect.left + startRect.width / 2 : startRect.left + startRect.width / 2;
    const fromY = from ? startRect.top + startRect.height / 2 : startRect.top + startRect.height / 2;
    const onMove = (ev: PointerEvent) => showArrow(fromX, fromY, ev.clientX, ev.clientY);
    const onLeave = () => hideArrow();
    stage.addEventListener('pointermove', onMove);
    stage.addEventListener('pointerleave', onLeave);
    root.querySelectorAll<HTMLElement>('.unit.plate[data-seat], .unit.card, .unit.shape-circle, .unit.cell').forEach((el) => {
      const isPlate = el.classList.contains('plate');
      const isCell = el.classList.contains('cell');
      const seat = isPlate ? Number(el.dataset.seat) : -1;
      const cardUid = isPlate ? -1 : Number(el.dataset.uid);
      // valid target depends on the action's kind
      const wantPlayer = activeA.target?.kind === 'player';
      const wantCard = activeA.target?.kind === 'card';
      const wantSlot = activeA.target?.kind === 'slot';
      if (wantSlot) { if (!isCell) return; }
      else if ((wantPlayer && !isPlate) || (wantCard && isPlate)) return;
      const legal = activeA.target?.targets ?? activeA.target?.seats;
      if (legal && !legal.includes(isPlate ? seat : cardUid)) return; // only legal targets highlight
      el.classList.add('targetable');
      const tid = isPlate ? seat : cardUid;
      if (st.target === tid) el.classList.add('targeted');
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        st.target = tid;
        const needSelect = !!(activeA as ActionView).select && st.selected.size === 0;
        if (!needSelect) fire(activeA, isPlate ? undefined : cardUid);
        else renderGeneric(root, view, send);
      });
    });
  }

  // Auto-enter target-picking when the prompt's only meaningful action is a target pick (no select step):
  // e.g. werewolf kill/check/vote, or a chained step from the game. No extra button click needed.
  if (!activeA && !selectAction) {
    const tgtA = actions.find((a) => (a as ActionView).target || (a as { needsTarget?: boolean }).needsTarget) as ActionView | undefined;
    if (tgtA) { st.activeAction = tgtA.type; renderGeneric(root, view, send); return; }
  }
  if (view.over) {
    const o = document.createElement('div'); o.className = 'over';
    const w = view.over.winner;
    const wName = typeof w === 'number' && w >= 0 ? (view.seats.find((x) => x.seat === w)?.name ?? `P${w + 1}`) : '';
    o.textContent = wName ? `${wName} 获胜` : (view.over.text === 'done' ? '平局' : view.over.text);
    root.appendChild(o);
  }
  void hoverMenu; void promptBar; void hideArrow;
}

/** Draw a view: a registered custom renderer if any, else the generic renderer. */
export function draw(root: HTMLElement, view: GameView, send: (msg: Record<string, unknown>) => void): void {
  const custom = renderers.get(view.game);
  if (custom) custom(root, view, send);
  else renderGeneric(root, view, send);
}

export type { SolvedItem };
