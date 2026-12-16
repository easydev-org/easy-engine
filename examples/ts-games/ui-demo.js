// UI kit showcase: every widget in one interactive page. Verifies button, panel, bar/hpBar, toast,
// slider, checkbox, dropdown and DOM-backed text input.
import { Game } from './game.js';
import { Ui, DefaultTheme } from './ui-kit.js';
import { I18n } from './i18n.js';
const W = 720, H = 560;
class UiDemo {
    game;
    ui;
    hover = 0.6;
    volume = 0.5;
    loop = true;
    quality = 1;
    name = 'Player One';
    toastLife = 0;
    modalOpen = false;
    modalResult = '';
    /** transient aria-live announcement (toast/modal) that overrides the value summary until it expires */
    announcement = '';
    announcementUntil = 0;
    clock = 0;
    /** polite aria-live region announcing widget value changes for screen readers */
    statusEl;
    /** visually-hidden DOM dialog mirroring the canvas modal (role/aria-modal/label + focus management) */
    dialogEl;
    modalWasOpen = false;
    prevFocus;
    lastStatus = '';
    i18n = new I18n({
        base: 'en',
        initial: 'en',
        storageKey: 'easy-engine:locale',
        tables: {
            en: { title: 'easy-engine · UI kit', click: 'Click me', disabled: 'Disabled', hp: 'HP bars',
                hover: 'Hover intensity: {v}', loop: 'Loop animation', quality: 'Quality', name: 'Player name',
                showToast: 'Show toast', openModal: 'Open modal', live: 'Live values', preview: 'preview bar',
                hoverRow: 'Hover', loopRow: 'Loop', qualityRow: 'Quality', nameRow: 'Name', modalRow: 'Modal', toast: 'Hello from the toast!', modalTitle: 'Confirm', modalBody: 'This is a modal dialog on the engine.', cancel: 'Cancel', ok: 'OK', clicked: 'Button clicked!', optLow: 'Low', optMed: 'Medium', optHigh: 'High', optUltra: 'Ultra', lang: 'Lang: EN', statusHover: 'Hover {v}', statusLoop: 'Loop {v}', statusQuality: 'Quality {v}', statusToast: 'Toast: {msg}', statusModal: 'Dialog: {result}' },
            zh: { title: 'easy-engine · 界面套件', click: '点我', disabled: '已禁用', hp: '血条',
                hover: '悬停强度：{v}', loop: '循环动画', quality: '画质', name: '玩家名',
                showToast: '显示提示', openModal: '打开弹窗', live: '实时数值', preview: '预览条',
                hoverRow: '悬停', loopRow: '循环', qualityRow: '画质', nameRow: '名称', modalRow: '弹窗', toast: '来自提示的消息！', modalTitle: '确认', modalBody: '这是引擎上的模态对话框。', cancel: '取消', ok: '确定', clicked: '按钮已点击！', optLow: '低', optMed: '中', optHigh: '高', optUltra: '极高', lang: '语言：中文', statusHover: '悬停 {v}', statusLoop: '循环 {v}', statusQuality: '画质 {v}', statusToast: '提示：{msg}', statusModal: '弹窗：{result}' },
            ar: { title: 'محرك easy — واجهة', click: 'اضغط', disabled: 'معطّل', hp: 'أشرطة الصحة',
                hover: 'شدة التمرير: {v}', loop: 'تكرار الحركة', quality: 'الجودة', name: 'اسم اللاعب',
                showToast: 'أظهر تنبيهًا', openModal: 'افتح النافذة', live: 'القيم الحية', preview: 'شريط المعاينة',
                hoverRow: 'التمرير', loopRow: 'التكرار', qualityRow: 'الجودة', nameRow: 'الاسم', modalRow: 'النافذة', toast: 'مرحبًا من التنبيه!', modalTitle: 'تأكيد', modalBody: 'هذه نافذة حوارية على المحرك.', cancel: 'إلغاء', ok: 'موافق', clicked: 'تم النقر على الزر!', optLow: 'منخفض', optMed: 'متوسط', optHigh: 'عالٍ', optUltra: 'فائق', lang: 'اللغة: ع', statusHover: 'التمرير {v}', statusLoop: 'التكرار {v}', statusQuality: 'الجودة {v}', statusToast: 'تنبيه: {msg}', statusModal: 'نافذة: {result}' },
            ja: { title: 'easy-engine ・ UI キット', click: 'クリック', disabled: '無効', hp: 'HP バー',
                hover: 'ホバー強度: {v}', loop: 'ループ再生', quality: '品質', name: 'プレイヤー名',
                showToast: 'トースト表示', openModal: 'モーダルを開く', live: 'ライブ値', preview: 'プレビューバー',
                hoverRow: 'ホバー', loopRow: 'ループ', qualityRow: '品質', nameRow: '名前', modalRow: 'モーダル', toast: 'トーストからのメッセージ！', modalTitle: '確認', modalBody: 'これはエンジン上のモーダルダイアログです。', cancel: 'キャンセル', ok: 'OK', clicked: 'ボタンがクリックされました！', optLow: '低', optMed: '中', optHigh: '高', optUltra: '最高', lang: '言語: 日本語', statusHover: 'ホバー {v}', statusLoop: 'ループ {v}', statusQuality: '品質 {v}', statusToast: 'トースト: {msg}', statusModal: 'ダイアログ: {result}' },
            de: { title: 'easy-engine · UI-Bausatz', click: 'Klick mich', disabled: 'Deaktiviert', hp: 'HP-Leisten',
                hover: 'Hover-Intensität: {v}', loop: 'Schleife animieren', quality: 'Qualität', name: 'Spielername',
                showToast: 'Toast anzeigen', openModal: 'Dialog öffnen', live: 'Live-Werte', preview: 'Vorschauleiste',
                hoverRow: 'Hover', loopRow: 'Schleife', qualityRow: 'Qualität', nameRow: 'Name', modalRow: 'Dialog', toast: 'Hallo vom Toast!', modalTitle: 'Bestätigen', modalBody: 'Dies ist ein modaler Dialog auf der Engine.', cancel: 'Abbrechen', ok: 'OK', clicked: 'Button geklickt!', optLow: 'Niedrig', optMed: 'Mittel', optHigh: 'Hoch', optUltra: 'Ultra', lang: 'Sprache: DE', statusHover: 'Hover {v}', statusLoop: 'Schleife {v}', statusQuality: 'Qualität {v}', statusToast: 'Toast: {msg}', statusModal: 'Dialog: {result}' },
        },
        rtl: ['ar', 'he', 'fa', 'ur'],
    });
    init() {
        this.ui = new Ui(this.game.world, this.game.input, DefaultTheme, 100);
        this.ui.setScreen(W, H);
    }
    toggleLocale() {
        const order = ['en', 'zh', 'ar', 'ja', 'de'];
        const next = order[(order.indexOf(this.i18n.locale) + 1) % order.length];
        this.i18n.setLocale(next);
    }
    get values() { return { hover: this.hover, loop: this.loop, quality: this.quality }; }
    focusWidget(id) { this.ui.focus(id); }
    /** Push slider/checkbox/dropdown values to the aria-live region when they change. */
    announce() {
        if (!this.statusEl)
            return;
        const t = (k, p) => this.i18n.t(k, p);
        const quality = [t('optLow'), t('optMed'), t('optHigh'), t('optUltra')][this.quality] ?? '';
        const summary = `${t('statusHover', { v: this.hover.toFixed(2) })}; ${t('statusLoop', { v: String(this.loop) })}; ${t('statusQuality', { v: quality })}`;
        const active = this.clock < this.announcementUntil && this.announcement;
        const text = active ? this.announcement : summary;
        if (text !== this.lastStatus) {
            this.statusEl.textContent = text;
            this.lastStatus = text;
        }
    }
    /** Close the modal, recording the result (used by Escape / Cancel button). */
    closeModalWith(result) {
        this.modalOpen = false;
        this.modalResult = result;
        this.say(`${this.i18n.t('modalRow')}: ${result}`);
        this.announceTransient(this.i18n.t('statusModal', { result }));
    }
    /** Mirror the canvas modal as a DOM dialog with focusable Cancel/OK buttons, Escape-to-close, Tab trap. */
    syncDialog() {
        const el = this.dialogEl;
        if (!el)
            return;
        const open = this.modalOpen;
        if (open && !this.modalWasOpen) {
            // opening: set semantics, build focusable buttons, remember prior focus, move focus in
            el.hidden = false;
            el.setAttribute('role', 'dialog');
            el.setAttribute('aria-modal', 'true');
            el.setAttribute('aria-label', this.i18n.t('modalTitle'));
            el.innerHTML = '';
            const heading = document.createElement('div');
            heading.textContent = `${this.i18n.t('modalTitle')} — ${this.i18n.t('modalBody')}`;
            el.appendChild(heading);
            // real DOM buttons mirror the canvas Cancel/OK, tabbable + activatable
            const mk = (label, result) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.textContent = label;
                b.dataset.result = result;
                b.addEventListener('click', () => this.closeModalWith(result));
                el.appendChild(b);
                return b;
            };
            mk(this.i18n.t('cancel'), this.i18n.t('cancel'));
            mk(this.i18n.t('ok'), this.i18n.t('ok'));
            this.prevFocus = document.activeElement;
            el.querySelector('button')?.focus();
        }
        else if (!open && this.modalWasOpen) {
            // closing: hide and restore focus
            el.hidden = true;
            el.innerHTML = '';
            el.removeAttribute('role');
            el.removeAttribute('aria-modal');
            el.removeAttribute('aria-label');
            this.prevFocus?.focus?.();
            this.prevFocus = undefined;
        }
        this.modalWasOpen = open;
    }
    update(dt) {
        this.clock += dt;
        this.announce();
        this.syncDialog();
        const ui = this.ui;
        ui.begin();
        const t = (k, p) => this.i18n.t(k, p);
        const rtl = this.i18n.isRTL;
        ui.text(rtl ? W - 32 : 32, 30, t('title'), { size: 24, bold: true, anchorX: rtl ? 1 : 0, anchorY: 0.5, align: rtl ? 'right' : 'left' });
        if (ui.button(W - 120, 18, 100, 30, t('lang')))
            this.toggleLocale();
        // panel
        ui.panel(28, 56, 320, 480, {});
        // button
        if (ui.button(48, 78, 130, 40, t('click')))
            this.say(t('clicked'));
        ui.button(190, 78, 130, 40, t('disabled'), { enabled: false });
        // hp bars
        ui.text(48, 140, t('hp'), { size: 13, color: DefaultTheme.textDim, anchorX: 0, anchorY: 0.5 });
        ui.hpBar(48, 152, 272, 22, 30, 30);
        ui.hpBar(48, 180, 272, 22, 12, 30);
        ui.hpBar(48, 208, 272, 22, 4, 30);
        // slider
        ui.text(48, 252, t('hover', { v: this.hover.toFixed(2) }), { size: 13, anchorX: 0, anchorY: 0.5 });
        this.hover = ui.slider(48, 268, 272, 20, this.hover, { min: 0, max: 1, step: 0.05, id: 'hover' });
        // checkbox
        this.loop = ui.checkbox(48, 304, 24, this.loop, t('loop'));
        // dropdown
        ui.text(48, 348, t('quality'), { size: 13, anchorX: 0, anchorY: 0.5 });
        const q = ui.dropdown(48, 362, 200, 34, [t('optLow'), t('optMed'), t('optHigh'), t('optUltra')], this.quality, { id: 'quality' });
        if (q !== this.quality)
            this.quality = q;
        // text input (DOM overlay)
        ui.text(48, 416, t('name'), { size: 13, anchorX: 0, anchorY: 0.5 });
        this.name = ui.textInput(48, 430, 272, 34, this.name, { id: 'name', placeholder: 'Type a name…', maxLen: 20, ariaLabel: t('name') });
        // actions
        if (ui.button(48, 486, 130, 36, t('showToast'))) {
            this.say(t('toast'));
            this.announceTransient(t('statusToast', { msg: t('toast') }));
        }
        if (ui.button(190, 486, 130, 36, t('openModal'), { fill: 0x7d3f7d }))
            this.modalOpen = true;
        // right column: live preview text
        ui.panel(364, 56, 328, 200, {});
        ui.text(384, 78, t('live'), { size: 15, bold: true, anchorX: 0, anchorY: 0.5 });
        ui.text(384, 108, `${t('hoverRow')}: ${this.hover.toFixed(2)}`, { size: 14, anchorX: 0, anchorY: 0.5 });
        ui.text(384, 134, `${t('loopRow')}: ${this.loop}`, { size: 14, anchorX: 0, anchorY: 0.5 });
        ui.text(384, 160, `${t('qualityRow')}: ${[t('optLow'), t('optMed'), t('optHigh'), t('optUltra')][this.quality]}`, { size: 14, anchorX: 0, anchorY: 0.5 });
        ui.text(384, 186, `${t('nameRow')}: ${this.name}`, { size: 14, anchorX: 0, anchorY: 0.5 });
        ui.text(384, 212, `${t('modalRow')}: ${this.modalResult || '—'}`, { size: 14, anchorX: 0, anchorY: 0.5 });
        // a bar fed by the slider
        ui.text(384, 280, t('preview'), { size: 13, color: DefaultTheme.textDim, anchorX: 0, anchorY: 0.5 });
        ui.bar(384, 292, 288, 20, this.hover, 1, { fill: DefaultTheme.primary });
        if (this.toastLife > 0) {
            this.toastLife -= dt;
            ui.toast(t('toast'), this.toastLife, 320);
        }
        if (this.modalOpen) {
            const r = ui.modal({ title: t('modalTitle'), body: t('modalBody'), buttons: [t('cancel'), t('ok')] });
            if (r) {
                this.modalOpen = false;
                this.modalResult = r;
                this.say(`${t('modalRow')}: ${r}`);
                this.announceTransient(t('statusModal', { result: r }));
            }
        }
        ui.end();
    }
    say(msg) { this.toastMsg = msg; this.toastLife = 1.6; }
    /** Push a transient screen-reader announcement (toast / modal result) for ~2s. */
    announceTransient(text) { this.announcement = text; this.announcementUntil = this.clock + 2.0; }
    /** Public: push a transient announcement immediately (also called from update hooks). */
    announceTransientNow(text) { this.announcement = text; this.announcementUntil = this.clock + 2.0; if (this.statusEl) {
        this.statusEl.textContent = text;
        this.lastStatus = text;
    } }
    toastMsg = '';
}
async function main() {
    const game = await Game.create({ width: W, height: H, background: '#0f141b' });
    const stage = document.getElementById('stage');
    game.mount(stage);
    game.watchResize(stage);
    const d = new UiDemo();
    d.game = game;
    d.init();
    const sr = document.createElement('div');
    sr.id = 'uidemo-status';
    sr.setAttribute('role', 'status');
    sr.setAttribute('aria-live', 'polite');
    sr.setAttribute('aria-atomic', 'true');
    sr.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap';
    document.body.appendChild(sr);
    d.statusEl = sr;
    const dlg = document.createElement('div');
    dlg.id = 'uidemo-dialog';
    dlg.tabIndex = -1; // focusable programmatically
    dlg.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;outline:none';
    dlg.hidden = true;
    document.body.appendChild(dlg);
    d.dialogEl = dlg;
    // Escape closes the modal; Tab is trapped within the dialog's focusable buttons while open
    dlg.addEventListener('keydown', (e) => {
        if (d.modalWasOpen !== true)
            return;
        const buttons = Array.from(dlg.querySelectorAll('button'));
        if (e.key === 'Escape') {
            e.preventDefault();
            d.closeByEscape();
            return;
        }
        if (e.key === 'Tab' && buttons.length > 0) {
            e.preventDefault();
            const i = buttons.indexOf(document.activeElement);
            const next = e.shiftKey ? (i <= 0 ? buttons.length - 1 : i - 1) : (i + 1) % buttons.length;
            buttons[next].focus();
        }
    });
    game.start({ update: (dt) => d.update(dt), hitTest: () => undefined });
    d.statusText = () => d.statusEl ? (d.statusEl.textContent || '') : '';
    d.triggerToast = () => { d.say(d.i18n.t('toast')); d.announceTransientNow(d.i18n.t('statusToast', { msg: d.i18n.t('toast') })); };
    d.openModal = () => { d.modalOpen = true; };
    d.closeModal = () => { d.modalOpen = false; };
    Object.defineProperty(d, 'isModalOpen', { get() { return d.modalOpen; } });
    Object.defineProperty(d, 'modalResultValue', { get() { return d.modalResult; } });
    d.focusInsideDialog = () => { const el = d.dialogEl; return !!(el && !el.hidden && el.contains(document.activeElement)); };
    d.closeByEscape = () => { d.closeModalWith(d.i18n.t('cancel')); };
    d.focusedButton = () => { const b = document.activeElement; return b && b.tagName === 'BUTTON' ? (b.textContent || '') : ''; };
    d.dialogInfo = () => {
        const el = d.dialogEl;
        return el && !el.hidden ? { role: el.getAttribute('role'), modal: el.getAttribute('aria-modal'), label: el.getAttribute('aria-label'), focused: !!(el.contains(document.activeElement)) } : null;
    };
    d.confirmModal = (r) => { d.modalOpen = false; d.modalResult = r; d.announceTransientNow(d.i18n.t('statusModal', { result: r })); };
    Object.defineProperty(d, 'locale', { get() { return d.i18n.locale; } });
    d.setLocale = (l) => d.i18n.setLocale(l);
    d.titleText = () => d.i18n.t('title');
    Object.defineProperty(d, 'direction', { get() { return d.i18n.direction; } });
    d.titleInfo = () => {
        const t = [...d.game.world.iterate()].find((e) => e.text && e.text.content === d.i18n.t('title'));
        return t ? { x: t.transform.pos.x, anchorX: t.text.anchorX, align: t.text.align, content: t.text.content } : null;
    };
    // expose localized live-values rows + helpers to trigger toast/modal for e2e
    const ud = d;
    ud.liveLabels = () => ({
        hover: d.i18n.t('hoverRow'), loop: d.i18n.t('loopRow'), quality: d.i18n.t('qualityRow'),
        name: d.i18n.t('nameRow'), modal: d.i18n.t('modalRow'), preview: d.i18n.t('preview'),
    });
    ud.modalStrings = () => ({ title: d.i18n.t('modalTitle'), body: d.i18n.t('modalBody'), cancel: d.i18n.t('cancel'), ok: d.i18n.t('ok') });
    ud.dropdownOptions = () => [d.i18n.t('optLow'), d.i18n.t('optMed'), d.i18n.t('optHigh'), d.i18n.t('optUltra')];
    ud.toastText = () => d.i18n.t('toast');
    ud.clickedText = () => d.i18n.t('clicked');
    // find rendered live-values row text on the canvas world (by sampling left panel x=384)
    ud.renderedRows = () => {
        const out = [];
        for (const e of d.game.world.iterate()) {
            if (e.text && Math.round(e.transform.pos.x) === 384 && e.transform.pos.y >= 100 && e.transform.pos.y <= 220)
                out.push(e.text.content);
        }
        return out;
    };
    window.__uidemo = d;
}
main().catch(e => { console.error(e); document.body.innerHTML = `<pre style="color:#f66;padding:20px">${e}</pre>`; });
//# sourceMappingURL=ui-demo.js.map