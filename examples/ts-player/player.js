// Scene player: load a scene JSON (exported by the editor) and run it. Closes the editor->play loop.
// URL: player.html?scene=my-scene.json (defaults to scene.json). Renders sprites/shapes/text, loads
// an atlas if present, and supports basic interaction (drag to move any entity, click to select).
// Demonstrates the persistence + remappable-input layers: it saves/restores a named slot and lets you
// rebind movement keys at runtime.
import { Game } from './game.js';
import { deserialize } from './scene.js';
import { SaveManager, defaultStorage } from './save.js';
import { I18n } from './i18n.js';
const W = 800, H = 600;
const SLOT = 'player-scene';
async function main() {
    const game = await Game.create({ width: W, height: H, background: '#0f141b' });
    const stage = document.getElementById('stage');
    game.mount(stage);
    game.watchResize(stage);
    // atlas (optional)
    try {
        const atlas = await (await fetch('./atlas.json')).json();
        await game.renderer.loadAtlas('./' + atlas.image, atlas.frames);
    }
    catch { /* no atlas */ }
    const savemgr = new SaveManager(defaultStorage());
    const i18n = new I18n({
        base: 'en', initial: 'en', storageKey: 'easy-engine:locale',
        tables: {
            en: { saved: 'Saved slot "{slot}"', rebound: 'Rebound {action} to {keys}', restored: 'Restored saved slot "{slot}"', loaded: 'Loaded {n} entities from {src}', help: 'drag to move · arrows/WASD move the hero', lang: 'Lang', loadFailed: 'Failed to load {src}: {err}', statusLoaded: 'Scene loaded: {n} entities. {sel}', statusSel: 'Selected {name}.', statusNone: 'Nothing selected.' },
            zh: { saved: '已保存存档 "{slot}"', rebound: '已将 {action} 重新绑定到 {keys}', restored: '已恢复存档 "{slot}"', loaded: '已加载 {n} 个实体（来自 {src}）', help: '拖动移动 · 方向键/WASD 移动英雄', lang: '语言', loadFailed: '加载 {src} 失败：{err}', statusLoaded: '场景已加载：{n} 个实体。{sel}', statusSel: '已选择 {name}。', statusNone: '未选择。' },
            ar: { saved: 'تم حفظ "{slot}"', rebound: 'تمت إعادة ربط {action} بـ {keys}', restored: 'تمت استعادة الحفظ "{slot}"', loaded: 'تم تحميل {n} كائنًا من {src}', help: 'اسحب للتحريك · الأسهم/WASD لتحريك البطل', lang: 'اللغة', loadFailed: 'تعذر تحميل {src}: {err}', statusLoaded: 'تم تحميل المشهد: {n} كائنًا. {sel}', statusSel: 'تم تحديد {name}.', statusNone: 'لا شيء محدد.' },
            ja: { saved: 'セーブ "{slot}" を保存しました', rebound: '{action} を {keys} に再割り当て', restored: 'セーブ "{slot}" を復元しました', loaded: '{src} から {n} 個のエンティティを読み込みました', help: 'ドラッグで移動 · 矢印キー/WASD でヒーロー移動', lang: '言語', loadFailed: '{src} の読み込みに失敗しました: {err}', statusLoaded: 'シーン読み込み済み: エンティティ {n} 個。{sel}', statusSel: '{name} を選択。', statusNone: '未選択。' },
            de: { saved: 'Spielstand "{slot}" gespeichert', rebound: '{action} auf {keys} umbelegt', restored: 'Spielstand "{slot}" wiederhergestellt', loaded: '{n} Entitäten aus {src} geladen', help: 'Ziehen zum Bewegen · Pfeile/WASD bewegt den Helden', lang: 'Sprache', loadFailed: '{src} konnte nicht geladen werden: {err}', statusLoaded: 'Szene geladen: {n} Entitäten. {sel}', statusSel: '{name} ausgewählt.', statusNone: 'Nichts ausgewählt.' },
        },
        rtl: ['ar'],
    });
    // scene from ?scene= or scene.json
    const param = new URLSearchParams(location.search).get('scene') || 'scene.json';
    let scene;
    try {
        scene = await (await fetch(param)).json();
    }
    catch (err) {
        document.getElementById('stage').innerHTML = `<pre style="color:#f66;padding:20px">${i18n.t('loadFailed', { src: param, err: String(err) })}</pre>`;
        return;
    }
    // restore a previously saved slot (persistence), else load the fetched scene
    const restored = savemgr.loadInto(SLOT, game.world);
    if (!restored)
        deserialize(game.world, scene);
    let sel;
    let dragging = false, dx = 0, dy = 0;
    const hero = () => [...game.world.iterate()].find((e) => e.name === 'hero');
    const label = document.getElementById('hint');
    let langBtn;
    const renderHint = () => {
        const body = restored ? i18n.t('restored', { slot: SLOT }) : i18n.t('loaded', { n: game.world.count(), src: param });
        label.textContent = body + ' — ' + i18n.t('help');
        label.style.direction = i18n.direction;
        if (langBtn)
            langBtn.textContent = i18n.t('lang');
    };
    renderHint();
    // a small locale toggle (DOM button) cycling en -> zh -> ar -> ja -> de
    langBtn = document.createElement('button');
    langBtn.id = 'lang';
    langBtn.textContent = i18n.t('lang');
    langBtn.style.cssText = 'position:fixed;right:10px;bottom:8px;font:12px system-ui;padding:4px 8px;background:#1f6feb;color:#fff;border:0;border-radius:6px;cursor:pointer;z-index:5';
    const order = ['en', 'zh', 'ar', 'ja', 'de'];
    langBtn.addEventListener('click', () => { i18n.setLocale(order[(order.indexOf(i18n.locale) + 1) % order.length]); renderHint(); });
    document.body.appendChild(langBtn);
    // localized confirmation line for save/rebind actions
    const confirm = document.createElement('div');
    confirm.id = 'confirm';
    // accessibility: a polite live region so save/rebind confirmations are announced to screen readers
    confirm.setAttribute('role', 'status');
    confirm.setAttribute('aria-live', 'polite');
    confirm.setAttribute('aria-atomic', 'true');
    confirm.style.cssText = 'position:fixed;left:10px;top:8px;font:12px system-ui;color:#7ee787;pointer-events:none;z-index:5';
    document.body.appendChild(confirm);
    // accessibility: polite live region summarising scene/selection for screen readers
    const status = document.createElement('div');
    status.id = 'player-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('aria-atomic', 'true');
    status.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap';
    document.body.appendChild(status);
    let lastStatus = '';
    let transientUntil = 0;
    let transientText = '';
    const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const announceTransient = (text) => { transientText = text; transientUntil = clock() + 2000; status.textContent = text; lastStatus = text; };
    const announce = () => {
        const active = clock() < transientUntil && transientText;
        const selText = sel ? i18n.t('statusSel', { name: sel.name ?? '?' }) : i18n.t('statusNone');
        const text = active ? transientText : i18n.t('statusLoaded', { n: game.world.count(), sel: selText });
        if (text !== lastStatus) {
            status.textContent = text;
            lastStatus = text;
        }
    };
    let confirmTimer = 0;
    const showConfirm = (text) => {
        confirm.textContent = text;
        confirm.style.direction = i18n.direction;
        confirmTimer = Date.now();
        setTimeout(() => { if (Date.now() - confirmTimer >= 1500)
            confirm.textContent = ''; }, 1600);
    };
    window.__setConfirm = showConfirm;
    // remappable input: "left/right/up/down" default to arrows+WASD; a key rebound via __player.rebind()
    // drives the same action. We move the hero by held actions each frame.
    const SPEED = 160;
    game.start({
        hitTest: (x, y) => game.hitTestPoint(x, y),
        update: (dt) => {
            announce();
            // keyboard-driven hero movement via action names (remappable)
            const h = hero();
            if (h) {
                const s = dt * SPEED; // dt is in seconds (fixedStep)
                if (game.input.action('left'))
                    h.transform.pos.x -= s;
                if (game.input.action('right'))
                    h.transform.pos.x += s;
                if (game.input.action('up'))
                    h.transform.pos.y -= s;
                if (game.input.action('down'))
                    h.transform.pos.y += s;
            }
            const p = game.input.pointer;
            if (p.down) {
                const hit = game.hitTestPoint(p.x, p.y);
                sel = hit;
                if (sel) {
                    dx = p.x - sel.transform.pos.x;
                    dy = p.y - sel.transform.pos.y;
                    dragging = true;
                }
            }
            if (p.pressed && dragging && sel) {
                sel.transform.pos.x = p.x - dx;
                sel.transform.pos.y = p.y - dy;
            }
            if (p.up)
                dragging = false;
        },
    });
    window.__player = {
        get locale() { return i18n.locale; },
        setLocale(l) { const ok = i18n.setLocale(l); renderHint(); return ok; },
        hintText() { return label.textContent || ''; },
        hintDirection() { return label.style.direction || 'ltr'; },
        get count() { return game.world.count(); },
        get selected() { return sel?.name; },
        frameOf(name) { const e = [...game.world.iterate()].find((x) => x.name === name); return e?.sprite?.frame ?? -1; },
        loadScene(json) { deserialize(game.world, json); return game.world.count(); },
        // persistence
        save() { const r = savemgr.save(SLOT, game.world, { excludeTag: 'ui', state: { savedBy: 'player' } }); showConfirm(i18n.t('saved', { slot: SLOT })); return r.savedAt; },
        get confirmText() { return confirm.textContent || ''; },
        statusText() { return status.textContent || ''; },
        hasSave() { return savemgr.has(SLOT); },
        clearSave() { savemgr.clear(SLOT); },
        // input remapping
        rebind(action, keys) { game.input.rebind(action, keys); const msg = i18n.t('rebound', { action, keys: keys.join('/') }); showConfirm(msg); announceTransient(msg); },
        actionHeld(action) { return game.input.action(action); },
        heroX() { return hero()?.transform.pos.x ?? -1; },
        heroY() { return hero()?.transform.pos.y ?? -1; },
        game,
    };
}
main().catch((e) => { console.error(e); document.body.innerHTML = `<pre style="color:#f66;padding:20px">${e}</pre>`; });
//# sourceMappingURL=player.js.map