// Replay viewer: loads a 三国杀 replay file (seed + action log, optionally snapshot-anchored) and lets
// you step through it frame by frame. Uses the SAME rules module as play — a replay is just playReplay
// stopped at successive points, so what you see is exactly how the game resolved.
//
// Sources: ?replay=<url to .json>  or drag-drop a file, or the built-in sample.
import { playReplay, viewOf, type SGReplayFile } from './cardengine/sanguosha.js';

const $ = (id: string) => document.getElementById(id)!;
const board = $('board');
const hud = $('hud');
const IDENT_ZH: Record<string, string> = { lord: '主公', loyalist: '忠臣', rebel: '反贼' };
const SUIT: Record<string, string> = { spade: '♠', heart: '♥', club: '♣', diamond: '♦' };
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

let file: SGReplayFile | undefined;
let step = 0;               // how many actions are applied
let maxStep = 0;

function render() {
  if (!file) { board.innerHTML = '<div class="waiting">载入回放中…</div>'; return; }
  const g = playReplay(file, step);
  const view = viewOf(g, 0); // spectate from seat 0's perspective (own-hand visible for that seat)
  hud.textContent = `第 ${step} / ${maxStep} 步 · 回合 ${view.turn.number} · 轮到 ${view.players[view.turn.active]?.name ?? '?'}`;
  board.innerHTML = '';
  for (const p of view.players) {
    const card = document.createElement('div');
    card.className = 'seat' + (p.alive ? '' : ' dead') + (p.seat === view.turn.active ? ' active' : '');
    card.innerHTML = `
      <div class="row"><span class="name">${escapeHtml(p.name)}</span>
        <span class="ident ${p.identity}">${p.isLord ? '👑' : ''}${IDENT_ZH[p.identity] ?? p.identity}</span></div>
      <div class="row hp">${'❤'.repeat(p.hp)}${'·'.repeat(Math.max(0, p.maxHp - p.hp))} <span class="num">${p.hp}/${p.maxHp}</span></div>
      <div class="equip">${p.equip.map((e) => `<span class="eq">${escapeHtml(e.name)}</span>`).join('') || '<span class="muted">无装备</span>'}</div>
      <div class="handcount">手牌 ${p.handCount}</div>`;
    board.appendChild(card);
  }
  if (view.over) {
    const over = document.createElement('div');
    over.className = 'over';
    over.textContent = view.over.winner === 'draw' ? '平局' : `胜者：${view.players[view.over.winner as number]?.name ?? ''}`;
    board.appendChild(over);
  }
  const scrub = $('scrub') as HTMLInputElement;
  scrub.max = String(maxStep);
  scrub.value = String(step);
  $('stepLabel').textContent = `${step}/${maxStep}`;
}

function setStep(n: number) { step = Math.max(0, Math.min(maxStep, n)); render(); }

async function load(url?: string) {
  try {
    if (url) {
      const res = await fetch(url);
      file = await res.json() as SGReplayFile;
    } else if (!file) {
      file = await (await fetch('./sample-replay.json')).json() as SGReplayFile;
    }
    maxStep = file.actions.length;
    step = maxStep; // open at the end by default
    render();
  } catch (e) {
    board.innerHTML = `<div class="waiting">无法载入回放：${escapeHtml(String(e))}</div>`;
  }
}

function wire() {
  ($('first') as HTMLButtonElement).onclick = () => setStep(0);
  ($('prev') as HTMLButtonElement).onclick = () => setStep(step - 1);
  ($('next') as HTMLButtonElement).onclick = () => setStep(step + 1);
  ($('last') as HTMLButtonElement).onclick = () => setStep(maxStep);
  ($('scrub') as HTMLInputElement).oninput = (e) => setStep(Number((e.target as HTMLInputElement).value));
  // drag-drop a replay file
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', async (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0]; if (!f) return;
    file = JSON.parse(await f.text()) as SGReplayFile;
    maxStep = file.actions.length; step = maxStep; render();
  });
  // expose for e2e
  (window as unknown as { __replay: unknown }).__replay = {
    get step() { return step; },
    get maxStep() { return maxStep; },
    setStep,
    next: () => setStep(step + 1),
    prev: () => setStep(step - 1),
    get seats() { return document.querySelectorAll('.seat').length; },
    get view() { return file ? viewOf(playReplay(file, step), 0) : null; },
  };
}

async function main() {
  wire();
  const url = new URLSearchParams(location.search).get('replay') || undefined;
  await load(url);
}

main().catch((err) => { console.error(err); document.body.innerHTML = `<pre style="color:#f66;padding:16px">${err}</pre>`; });
