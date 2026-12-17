// Generic card-table renderer. Draws ANY GameView from its presentation data:
//   · layout DSL (seats: line/ring/duel/grid; zones: fan/row/grid/slot/stack) → the table
//   · cards as faces (name/rank/suit/note) or card backs (faceDown)
//   · structured prompt actions → buttons / card selection / target picking that emit intents
//
// A polished game can replace this for its own id with registerRenderer(id, fn) — it gets the same
// (view, send) and can draw anything, while still using the same intents.
//
// DOM-only (browser); no Node imports.
import type { GameView, CardView } from './cardengine/games/module.js';
import type { ActionView, LayoutView, ZoneLayout } from './presentation.js';
import { layoutFor } from './presentation.js';

/** A renderer draws the view into `root` and sends an intent message via `send(msg)`. The host glue decides how
 *  to deliver it (local .wasm host vs remote WebSocket), so a renderer never worries about transport. */
export type Renderer = (root: HTMLElement, view: GameView, send: (msg: Record<string, unknown>) => void) => void;

const renderers = new Map<string, Renderer>();
/** Register a custom renderer for a game id (tier 2: polished frontend). */
export function registerRenderer(gameId: string, r: Renderer): void { renderers.set(gameId, r); }
export function unregisterRenderer(gameId: string): void { renderers.delete(gameId); }
export function getRenderer(gameId: string): Renderer | undefined { return renderers.get(gameId); }

const esc = (s: string) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
function suitColor(suit?: string): string {
  if (!suit) return '';
  if (/[♥♦]|heart|diamond/i.test(suit)) return '#e5534b';
  if (/[♠♣]|spade|club/i.test(suit)) return '#e6edf3';
  return '';
}

/** One card face or back. */
export function cardHtml(c: CardView & { faceDown?: boolean }, opts: { selected?: boolean; selectable?: boolean; uid?: number } = {}): string {
  if (c.faceDown) return `<div class="card back${opts.selectable ? ' selectable' : ''}" data-uid="${c.uid}"></div>`;
  const color = suitColor(c.suit);
  const rank = c.rank ?? c.name;
  const corner = c.suit ? `${esc(rank)} ${esc(c.suit)}` : esc(rank);
  return `<button class="card${opts.selected ? ' sel' : ''}${opts.selectable ? ' selectable' : ''}" data-uid="${c.uid}"${color ? ` style="--suit-color:${color}"` : ''}>`
    + `<span class="corner"${color ? ` style="color:${color}"` : ''}>${corner}</span>`
    + `<span class="cname">${esc(c.name)}</span>`
    + (c.note ? `<b>${esc(c.note)}</b>` : '')
    + `</button>`;
}

function zoneClass(z?: ZoneLayout): string { return `zone zone-${z?.layout ?? 'row'}${z?.anchor ? ` anchor-${z.anchor}` : ''}`; }

/** Per-root selection state, so a re-render (same view, new selection) keeps what the player picked. */
const selectionState = new WeakMap<HTMLElement, { selected: Set<number>; target: number | null }>();

/** Draw the generic table (per-game layout fallback to layoutFor). Wires selection + intents. */
export function renderGeneric(root: HTMLElement, view: GameView, send: (msg: Record<string, unknown>) => void): void {
  const layout: LayoutView = view.layout ?? layoutFor(view.game);
  const seatLayout = layout.seats?.layout ?? 'line';
  let st = selectionState.get(root);
  if (!st) { st = { selected: new Set<number>(), target: null }; selectionState.set(root, st); }
  const selected = st.selected;
  const getTarget = () => st!.target;

  const actions = (view.prompt?.actions ?? []) as (ActionView | { type: string; label: string; needsTarget?: boolean })[];
  const selectAction = actions.find((a) => (a as ActionView).select) as ActionView | undefined;
  const targetAction = actions.find((a) => (a as ActionView).target) as ActionView | undefined;

  root.innerHTML = '';
  const table = document.createElement('div'); table.className = `table-layout seats-${seatLayout}`;

  // central table zone (view.table)
  if (view.table?.length || layout.zones?.table) {
    const tz = document.createElement('div'); tz.className = `${zoneClass(layout.zones?.table)} central`;
    tz.innerHTML = view.table?.length ? view.table.map((c) => cardHtml(c)).join('') : '<span class="muted">—</span>';
    table.appendChild(tz);
  }

  // seats
  const seatsWrap = document.createElement('div');
  seatsWrap.className = `seats seats-${seatLayout}${seatLayout === 'grid' ? ` cols-${layout.seats?.cols ?? 2}` : ''}`;
  for (const s of view.seats) {
    const el = document.createElement('section');
    el.className = 'seat' + (s.alive ? '' : ' dead') + (s.seat === view.you ? ' you' : '') + (view.turn.actor === s.seat ? ' active' : '');
    const handZone: ZoneLayout = layout.zones?.hand ?? { layout: 'fan' };
    let html = `<div class="r"><span class="nm">${esc(s.name)}</span><span class="st">${s.status.map(esc).join(' · ')}</span></div>`;
    if (s.hand?.length) {
      html += `<div class="${zoneClass(handZone)} hand">${s.hand.map((c) => cardHtml(c, { selected: selected.has(c.uid), selectable: !!selectAction })).join('')}</div>`;
    } else if (s.handCount > 0) {
      const backs = Array.from({ length: Math.min(s.handCount, 12) }, () => `<div class="card back"></div>`).join('');
      html += `<div class="${zoneClass(handZone)} hand">${backs}<span class="muted">手牌 ${s.handCount}</span></div>`;
    }
    for (const [zname, cards] of Object.entries(s.zones ?? {})) {
      const zdef = layout.zones?.[zname] ?? (zname === '随从' || zname === '战场' ? { layout: 'row' as const } : undefined);
      let list = cards.slice();
      if (zdef?.orderedBy) { const key = zdef.orderedBy; list.sort((a, b) => Number((a as unknown as Record<string, unknown>)[key] ?? 0) - Number((b as unknown as Record<string, unknown>)[key] ?? 0)); }
      html += `<div class="${zoneClass(zdef)}" data-zone="${esc(zname)}"><span class="zlabel">${esc(zname)}</span>`
        + list.map((c) => cardHtml(c as CardView, { selectable: targetAction?.target?.kind === 'card' || targetAction?.target?.kind === 'seat-or-card', selected: getTarget() === c.uid })).join('') + `</div>`;
    }
    el.innerHTML = html;
    if (targetAction?.target?.kind === 'player' || targetAction?.target?.kind === 'seat-or-card') {
      el.classList.add('targetable');
      if (getTarget() === s.seat) el.classList.add('targeted');
      el.addEventListener('click', (ev) => { if ((ev.target as HTMLElement).closest('.card')) return; st!.target = s.seat; renderGeneric(root, view, send); });
    }
    seatsWrap.appendChild(el);
  }
  table.appendChild(seatsWrap);
  root.appendChild(table);

  root.querySelectorAll<HTMLElement>('.card').forEach((el) => {
    const ds = el.dataset.uid;
    if (ds === undefined) return;
    const uid = Number(ds);
    if (Number.isNaN(uid)) return;
    el.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (selectAction?.select) {
        if (selectAction.select.min === 1 && selectAction.select.max === 1) { selected.clear(); selected.add(uid); }
        else if (selected.has(uid)) selected.delete(uid); else selected.add(uid);
        renderGeneric(root, view, send);
      } else if (targetAction?.target) { st!.target = uid; renderGeneric(root, view, send); }
    });
  });

  if (view.chips?.length) { const chips = document.createElement('div'); chips.className = 'chips'; chips.textContent = view.chips.join('  ·  '); root.appendChild(chips); }

  if (view.prompt) {
    const p = document.createElement('div'); p.className = 'prompt' + (view.prompt.yours ? ' yours' : '');
    const txt = document.createElement('span'); txt.textContent = view.prompt.text; p.appendChild(txt);
    if (view.prompt.yours) {
      for (const a of actions) {
        const b = document.createElement('button'); b.textContent = a.label;
        b.onclick = () => {
          const msg: Record<string, unknown> = { type: a.type, ...(((a as ActionView).payload) ?? {}) };
          if ((a as ActionView).select) msg.uids = [...selected];
          if ((a as ActionView).target) { const t = getTarget(); if (t !== null) msg.target = t; }
          else if ((a as { needsTarget?: boolean }).needsTarget) { const t = getTarget(); if (t !== null) msg.target = t; }
          send(msg);
          selected.clear(); st!.target = null;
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
