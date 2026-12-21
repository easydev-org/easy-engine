// Generic game-table renderer — PixiJS ONLY (no DOM drawing mode).
//
// The layout solver (layout.ts) turns a view into positioned items (SolvedTable). `renderPixi` draws the
// whole stage (boards, cells, pieces, cards, plates) on a PixiJS WebGL canvas using the Chogan design
// tokens. The DOM only provides:
//   · a transparent hit layer (positioned boxes with data-uid/data-seat + state classes) for clicks and
//     hover/target picking — no visible DOM drawing of game objects;
//   · the floating pill action menu and the dashed target arrow.
// Custom per-game renderers can still be registered with registerRenderer(id, fn).
import type { GameView } from './cardengine/games/module.js';
import type { ActionView } from './presentation.js';
import { solveTable, tableLayoutFor, type TableLayout } from './layout.js';
import { renderPixi, type PixiUiState } from './pixi-draw.js';

export type Renderer = (root: HTMLElement, view: GameView, send: (msg: Record<string, unknown>) => void) => void;

const renderers = new Map<string, Renderer>();
export function registerRenderer(gameId: string, r: Renderer): void { renderers.set(gameId, r); }
export function unregisterRenderer(gameId: string): void { renderers.delete(gameId); }
export function getRenderer(gameId: string): Renderer | undefined { return renderers.get(gameId); }

/** Per-root UI state (selection/target) that survives re-renders. */
interface UiState extends PixiUiState { hover: number | null; aspect?: number; lastView?: GameView; lastSend?: (msg: Record<string, unknown>) => void; sig?: string; dragging?: number | null }
const uiState = new WeakMap<HTMLElement, UiState>();
function stateOf(root: HTMLElement): UiState {
  let s = uiState.get(root);
  if (!s) {
    s = { selected: new Set(), target: null, hover: null, activeAction: null };
    uiState.set(root, s);
    if (typeof window !== 'undefined') {
      // Stage aspect changes with rotation / resize (phones): re-solve the layout against the new aspect
      // so cards stay undistorted.
      window.addEventListener('resize', () => {
        const cur = uiState.get(root);
        if (!cur || !cur.lastView || !cur.lastSend) return;
        const stEl = root.querySelector('.table-stage') as HTMLElement | null;
        if (!stEl || document.documentElement.clientWidth < 8 || document.documentElement.clientHeight < 8) return;
        // the canvas fills the viewport; on any size change re-fit the design box (Pixi + hit layer)
        renderGeneric(root, cur.lastView, cur.lastSend);
      });
    }
  }
  return s;
}

/** Draw the solved table with Pixi and build the transparent hit layer + menus. */
export function renderGeneric(root: HTMLElement, view: GameView, send: (msg: Record<string, unknown>) => void): void {
  const st = stateOf(root);
  const actions = (view.prompt?.actions ?? []) as (ActionView | { type: string; label: string; needsTarget?: boolean })[];
  const selectAction = actions.find((a) => (a as ActionView).select) as ActionView | undefined;
  const targetAction = actions.find((a) => (a as ActionView).target) as ActionView | undefined;

  const layout: TableLayout = view.layout && (view.layout as unknown as TableLayout).root
    ? (view.layout as unknown as TableLayout)
    : tableLayoutFor(view.game, view.seats?.length, view.you >= 0 ? view.you : 0);
  const D = layout.design;
  // signature of the visible state: if the same view/selection renders again, skip the DOM rebuild+redraw
  const sig = JSON.stringify([(view as unknown as { seq?: number }).seq ?? '', view.turn, view.prompt?.actions, view.over, [...st.selected], st.target, st.activeAction, view.lastPlays ?? null, view.seats.map((s) => [s.handCount, s.alive, s.status]), (view.table ?? []).map((c) => c.uid), (view.cells ?? []).length]);
  if (sig === st.sig && root.querySelector('.table-stage')) return;
  st.sig = sig;

  root.innerHTML = '';
  const stage = document.createElement('div');
  stage.className = 'table-stage pixi-mode';
  stage.style.setProperty('--design-w', String(D.w));
  stage.style.setProperty('--design-h', String(D.h));

  // Attach the stage BEFORE solving/drawing: its CSS box determines the ACTUAL aspect ratio (phones use
  // a full-height stage, not 16:9), and cards are solved against that aspect so they are never stretched.
  root.appendChild(stage);
  // The canvas fills the viewport; the design box is fitted (uniform scale, centred) inside it. The
  // transparent hit layer lives in an exactly matching fit-box so clicks line up with the drawing.
  const aspect = D.w / D.h;
  const vw = Math.max(1, window.innerWidth || root.clientWidth || D.w); const vh = Math.max(1, window.innerHeight || root.clientHeight || D.h);
  let fitW = Math.min(vw, vh * aspect), fitH = fitW / aspect;
  const box = document.createElement('div'); box.className = 'fit-box';
  box.style.cssText = `position:absolute;left:${(vw - fitW) / 2}px;top:${(vh - fitH) / 2}px;width:${fitW}px;height:${fitH}px;`;
  stage.appendChild(box);
  st.aspect = aspect; st.lastView = view; st.lastSend = send;
  const solved = solveTable(view, layout, aspect);
  // debug stats for tests (how many items the Pixi layer drew)
  stage.dataset.items = String(solved.items.length);
  stage.dataset.gridLines = String((solved.grids ?? []).filter((g) => g.kind === 'line').length);
  // Pixi draws everything (creates/attaches its canvas)
  renderPixi(root, stage, solved, view, st, actions, selectAction, targetAction);

  const selChoices = selectAction?.choices;
  const tgtKind = targetAction?.target?.kind;
  const tgtTargets = targetAction?.target?.targets;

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

    // hit-box classes mirror the item type so interaction + tests can address them
    if (it.kind === 'plate') {
      el.className = 'unit plate' + (it.seat === view.you ? ' you' : '');
    } else if (it.kind === 'cell') {
      el.className = 'unit cell' + (it.data && (it.data as { occupied?: number }).occupied !== undefined ? ' occupied' : '');
      const hint = it.data && (it.data as { hint?: string }).hint;
      if (hint) el.classList.add('hint-' + hint);
    } else if (it.shape === 'circle') {
      el.className = 'unit shape-circle' + (it.faceDown ? ' back' : '');
      if (it.color) el.dataset.color = String(it.color);
    } else if (it.shape === 'rect' || it.shape === 'roundRect' || it.shape === 'capsule' || it.shape === 'polygon') {
      el.className = `unit shape-${it.shape}` + (it.faceDown ? ' back' : '');
    } else {
      el.className = 'unit card ' + (it.faceDown ? 'back' : 'face');
    }

    const isObject = it.kind === 'card' || it.kind === 'cell';
    // Cards are ALWAYS selectable (even illegal ones): the rule check happens when the player tries to
    // play them (fire → the game rejects the intent and the UI shows the error), never by silently
    // ignoring the click. Immediate actions (chess/xiangqi piece pick) keep their legal-choice filter.
    const selectable = !!selectAction && isObject && it.uid >= 0 && (!selectAction.immediate || !selChoices || selChoices.includes(it.uid));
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
      // LONG-PRESS + DRAG to play: hold a card ≥ 180ms, drag it to the table/target and release.
      // A short click keeps the normal select behaviour above.
      el.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 && ev.pointerType === 'mouse') return;
        const startX = ev.clientX, startY = ev.clientY;
        let dragging = false; let ghost: HTMLElement | null = null; let timer: number | undefined;
        const start = () => {
          dragging = true; st.dragging = it.uid;
          ghost = el.cloneNode(true) as HTMLElement;
          ghost.classList.add('drag-ghost'); ghost.style.pointerEvents = 'none';
          ghost.style.position = 'fixed'; ghost.style.zIndex = '100002';
          const r0 = el.getBoundingClientRect();
          ghost.style.width = r0.width + 'px'; ghost.style.height = r0.height + 'px';
          ghost.style.left = r0.left + 'px'; ghost.style.top = r0.top + 'px';
          ghost.style.transition = 'none'; ghost.style.opacity = '0.92';
          document.body.appendChild(ghost);
          el.classList.add('dragging');
          try { el.setPointerCapture(ev.pointerId); } catch { /* */ }
        };
        const move = (e: PointerEvent) => {
          if (!dragging) {
            if (Math.hypot(e.clientX - startX, e.clientY - startY) > 10) { if (timer) clearTimeout(timer); } // moved before long-press: not a drag
            return;
          }
          if (ghost) { ghost.style.left = (e.clientX - (el.offsetWidth / 2)) + 'px'; ghost.style.top = (e.clientY - (el.offsetHeight / 2)) + 'px'; }
          // highlight the drop target under the pointer (seat plate or table)
          const under = document.elementFromPoint(e.clientX, e.clientY);
          stage.querySelectorAll('.unit.drop-hover').forEach((x) => x.classList.remove('drop-hover'));
          const dropEl = under?.closest('.unit.plate, .unit.card, .unit') as HTMLElement | null;
          if (dropEl && dropEl !== el) dropEl.classList.add('drop-hover');
        };
        const finish = (e: PointerEvent, cancelled: boolean) => {
          if (timer) clearTimeout(timer);
          el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', cancel);
          if (!dragging) return;
          stage.querySelectorAll('.unit.drop-hover').forEach((x) => x.classList.remove('drop-hover'));
          el.classList.remove('dragging');
          if (ghost) { ghost.remove(); ghost = null; }
          st.dragging = null;
          if (cancelled) return;
          ev.stopPropagation(); ev.preventDefault();
          // what was it dropped on?
          const under = document.elementFromPoint(e.clientX, e.clientY);
          const onEl = under?.closest('.unit') as HTMLElement | null;
          const onPlate = under?.closest('.unit.plate[data-seat]') as HTMLElement | null;
          // choose the action: a target action if dropped on a legal target/plate, else the select-based play
          const tgtA2 = actions.find((a) => (a as ActionView).target) as ActionView | undefined;
          const plainPlay = actions.find((a) => (a as ActionView).select && !(a as ActionView).target && !(a as ActionView).payload) as ActionView | undefined;
          st.selected.clear(); st.selected.add(it.uid);
          if (tgtA2 && onPlate) {
            const seat = Number(onPlate.dataset.seat); const legal = tgtA2.target?.targets ?? tgtA2.target?.seats;
            if (!legal || legal.includes(seat)) { st.target = seat; fire(tgtA2, it.uid); return; }
          }
          if (tgtA2 && onEl && onEl !== el) {
            const uid = Number(onEl.dataset.uid); const legal = tgtA2.target?.targets ?? tgtA2.target?.seats;
            if (Number.isFinite(uid) && (!legal || legal.includes(uid))) { st.target = uid; fire(tgtA2, it.uid); return; }
          }
          const droppedItem = solved.items.find((x) => x.uid === it.uid);
          const droppedWild = !!droppedItem && /wild/i.test(String(droppedItem.suit ?? '') + ' ' + String(droppedItem.name ?? ''));
          if (plainPlay && !droppedWild) { fire(plainPlay, it.uid); return; }
          // otherwise (wild card or no plain play): leave it selected; the action menu opens for it
          renderGeneric(root, view, send);
        };
        const up = (e: PointerEvent) => finish(e, false);
        const cancel = (e: PointerEvent) => finish(e, true);
        timer = window.setTimeout(start, 180);
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', cancel);
      });
    }
    box.appendChild(el);
  }

  // ---- Hearthstone-style interaction: hover a card -> action buttons appear; pick an action ->
  //      a dashed arrow follows the pointer to pick a target; click target to fire. ----
  const hoverMenu = document.createElement('div'); hoverMenu.className = 'hover-menu hidden'; root.appendChild(hoverMenu);
  const arrowSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  arrowSvg.setAttribute('class', 'target-arrow hidden'); arrowSvg.setAttribute('viewBox', '0 0 100 100'); arrowSvg.setAttribute('preserveAspectRatio', 'none');
  const arrowLine = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  arrowLine.setAttribute('x1', '0'); arrowLine.setAttribute('y1', '0'); arrowLine.setAttribute('x2', '100'); arrowLine.setAttribute('y2', '100');
  arrowLine.setAttribute('stroke', '#e5484d'); arrowLine.setAttribute('stroke-width', '1.2'); arrowLine.setAttribute('stroke-dasharray', '3 2'); arrowLine.setAttribute('vector-effect', 'non-scaling-stroke');
  const arrowHead = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); arrowHead.setAttribute('r', '0'); arrowHead.setAttribute('fill', '#e5484d');
  arrowSvg.appendChild(arrowLine); arrowSvg.appendChild(arrowHead);
  box.appendChild(arrowSvg);

  const activeA = st.activeAction ? actions.find((a) => a.type === st.activeAction) as ActionView | undefined : undefined;
  const pickingSlot = targetAction?.target?.kind === 'slot' || activeA?.target?.kind === 'slot';
  if (pickingSlot) stage.classList.add('is-picking');
  root.classList.toggle('is-picking', pickingSlot);
  const stageRect = () => box.getBoundingClientRect();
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
      if (legalSeats && !legalSeats.includes(seat)) return;
      el.classList.add('targetable');
      if (st.target === seat) el.classList.add('targeted');
      el.addEventListener('click', (ev) => { ev.stopPropagation(); st.target = seat; renderGeneric(root, view, send); });
    });
  }

  if (view.chips?.length) { const chips = document.createElement('div'); chips.className = 'chips'; chips.textContent = view.chips.join('  ·  '); root.appendChild(chips); }
  const menuFor = (): { uid: number; a: ActionView | { type: string; label: string; needsTarget?: boolean } }[] => {
    const out: { uid: number; a: ActionView | { type: string; label: string; needsTarget?: boolean } }[] = [];
    const selUids = [...st.selected];
    for (const a of actions) {
      const sel = (a as ActionView).select;
      if (!sel) continue;
      if (st.selected.size === 0) { if (sel.min === 0) out.push({ uid: -2, a }); continue; }
      for (const u of selUids) {
        // user-driven select actions accept ANY selected card and let the game reject illegal ones;
        // colour-payload variants (UNO wild) are only offered for their own card (choices).
        const restrict = !!(a as ActionView).payload?.color || (a as ActionView).immediate;
        if (!restrict || !(a as ActionView).choices || (a as ActionView).choices!.includes(u)) out.push({ uid: u, a });
      }
    }
    for (const a of actions) if (!(a as ActionView).select && !(a as ActionView).target) out.push({ uid: -2, a });
    return out;
  };
  {
    const items = menuFor();
    let anchor: HTMLElement | null = null;
    if (st.selected.size) anchor = stage.querySelector(`.unit[data-uid="${[...st.selected][0]}"]`) as HTMLElement | null;
    if (st.hover !== null && !anchor) anchor = stage.querySelector(`.unit[data-uid="${st.hover}"]`) as HTMLElement | null;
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
      const selItem = st.selected.size ? solved.items.find((it) => it.uid === [...st.selected][0]) : undefined;
      const isWild = !!selItem && /wild/i.test(String(selItem.suit ?? '') + ' ' + String(selItem.name ?? ''));
      // when a wild card is selected the 4 colour buttons replace the plain play button; when a non-wild
      // is selected the payload-less play action is the single 出牌 button.
      for (const { a } of items) {
        const hasColorPayload = !!(a as ActionView).payload?.color;
        if (!isWild && hasColorPayload) continue;
        const isPlay = !!(a as ActionView).select && isWild && a.type === 'play' && !hasColorPayload;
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
      const phone = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width:860px)').matches;
      if (phone) {
        hoverMenu.style.left = ''; hoverMenu.style.top = ''; hoverMenu.style.transform = '';
        hoverMenu.classList.add('phone-menu');
      } else if (anchor) {
        const cr = anchor.getBoundingClientRect();
        hoverMenu.style.left = `${Math.min(Math.max(0, cr.left - rct.left), rct.width - 140)}px`;
        hoverMenu.style.top = `${Math.max(0, cr.top - rct.top - 46)}px`;
      } else {
        hoverMenu.style.left = '50%'; hoverMenu.style.top = '10px'; hoverMenu.style.transform = 'translateX(-50%)';
      }
      if (!phone) hoverMenu.classList.remove('phone-menu');
    }
  }
  function fire(a: ActionView | { type: string; label: string; needsTarget?: boolean }, uid?: number, extra?: Record<string, unknown>): void {
    const msg: Record<string, unknown> = { type: a.type, ...(((a as ActionView).payload) ?? {}) };
    if ((a as ActionView).select) {
      if (uid !== undefined) { st.selected.clear(); st.selected.add(uid); }
      const ids = [...st.selected];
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
      const wantPlayer = activeA.target?.kind === 'player';
      const wantCard = activeA.target?.kind === 'card';
      const wantSlot = activeA.target?.kind === 'slot';
      if (wantSlot) { if (!isCell) return; }
      else if ((wantPlayer && !isPlate) || (wantCard && isPlate)) return;
      const legal = activeA.target?.targets ?? activeA.target?.seats;
      if (legal && !legal.includes(isPlate ? seat : cardUid)) return;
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

  if (!activeA && !selectAction) {
    const tgtA = actions.find((a) => (a as ActionView).target || (a as { needsTarget?: boolean }).needsTarget) as ActionView | undefined;
    if (tgtA) { st.activeAction = tgtA.type; renderGeneric(root, view, send); return; }
  }
  if (view.over) {
    const o = document.createElement('div'); o.className = 'over';
    const w = view.over.winner;
    const wName = typeof w === 'number' && w >= 0 ? (view.seats.find((x) => x.seat === w)?.name ?? `P${w + 1}`) : '';
    const msg = document.createElement('span'); msg.className = 'over__msg';
    msg.textContent = wName ? `${wName} 获胜` : (view.over.text === 'done' ? '平局' : view.over.text);
    o.appendChild(msg);
    const again = document.createElement('button'); again.className = 'btn btn--primary btn--sm over__again'; again.textContent = '再来一局';
    again.onclick = (ev) => { ev.stopPropagation(); send({ type: 'restart' }); };
    o.appendChild(again);
    root.appendChild(o);
  }
  void hoverMenu; void hideArrow;
}

/** Draw a view: a registered custom renderer if any, else the generic (Pixi) renderer. */
export function draw(root: HTMLElement, view: GameView, send: (msg: Record<string, unknown>) => void): void {
  const custom = renderers.get(view.game);
  if (custom) custom(root, view, send);
  else renderGeneric(root, view, send);
}

export type { SolvedItem } from './layout.js';
