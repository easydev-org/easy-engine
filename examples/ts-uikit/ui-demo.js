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
    i18n = new I18n({
        base: 'en',
        initial: 'en',
        tables: {
            en: { title: 'easy-engine · UI kit', click: 'Click me', disabled: 'Disabled', hp: 'HP bars',
                hover: 'Hover intensity: {v}', loop: 'Loop animation', quality: 'Quality', name: 'Player name',
                showToast: 'Show toast', openModal: 'Open modal', live: 'Live values', preview: 'preview bar',
                lang: 'Lang: EN' },
            zh: { title: 'easy-engine · 界面套件', click: '点我', disabled: '已禁用', hp: '血条',
                hover: '悬停强度：{v}', loop: '循环动画', quality: '画质', name: '玩家名',
                showToast: '显示提示', openModal: '打开弹窗', live: '实时数值', preview: '预览条',
                lang: '语言：中文' },
        },
    });
    init() {
        this.ui = new Ui(this.game.world, this.game.input, DefaultTheme, 100);
        this.ui.setScreen(W, H);
    }
    toggleLocale() { this.i18n.setLocale(this.i18n.locale === 'en' ? 'zh' : 'en'); }
    get values() { return { hover: this.hover, loop: this.loop, quality: this.quality }; }
    focusWidget(id) { this.ui.focus(id); }
    update(dt) {
        const ui = this.ui;
        ui.begin();
        const t = (k, p) => this.i18n.t(k, p);
        ui.text(32, 30, t('title'), { size: 24, bold: true, anchorX: 0, anchorY: 0.5 });
        if (ui.button(W - 120, 18, 100, 30, t('lang')))
            this.toggleLocale();
        // panel
        ui.panel(28, 56, 320, 480, {});
        // button
        if (ui.button(48, 78, 130, 40, t('click')))
            this.say('Button clicked!');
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
        const q = ui.dropdown(48, 362, 200, 34, ['Low', 'Medium', 'High', 'Ultra'], this.quality, { id: 'quality' });
        if (q !== this.quality)
            this.quality = q;
        // text input (DOM overlay)
        ui.text(48, 416, t('name'), { size: 13, anchorX: 0, anchorY: 0.5 });
        this.name = ui.textInput(48, 430, 272, 34, this.name, { id: 'name', placeholder: 'Type a name…', maxLen: 20 });
        // actions
        if (ui.button(48, 486, 130, 36, t('showToast')))
            this.say('Hello from the toast!');
        if (ui.button(190, 486, 130, 36, t('openModal'), { fill: 0x7d3f7d }))
            this.modalOpen = true;
        // right column: live preview text
        ui.panel(364, 56, 328, 200, {});
        ui.text(384, 78, t('live'), { size: 15, bold: true, anchorX: 0, anchorY: 0.5 });
        ui.text(384, 108, `Hover:   ${this.hover.toFixed(2)}`, { size: 14, anchorX: 0, anchorY: 0.5 });
        ui.text(384, 134, `Loop:    ${this.loop}`, { size: 14, anchorX: 0, anchorY: 0.5 });
        ui.text(384, 160, `Quality: ${['Low', 'Medium', 'High', 'Ultra'][this.quality]}`, { size: 14, anchorX: 0, anchorY: 0.5 });
        ui.text(384, 186, `Name:    ${this.name}`, { size: 14, anchorX: 0, anchorY: 0.5 });
        ui.text(384, 212, `Modal:   ${this.modalResult || '—'}`, { size: 14, anchorX: 0, anchorY: 0.5 });
        // a bar fed by the slider
        ui.text(384, 280, 'preview bar', { size: 13, color: DefaultTheme.textDim, anchorX: 0, anchorY: 0.5 });
        ui.bar(384, 292, 288, 20, this.hover, 1, { fill: DefaultTheme.primary });
        if (this.toastLife > 0) {
            this.toastLife -= dt;
            ui.toast('Hello from the toast!', this.toastLife, 320);
        }
        if (this.modalOpen) {
            const r = ui.modal({ title: 'Confirm', body: 'This is a modal dialog on the engine.', buttons: ['Cancel', 'OK'] });
            if (r) {
                this.modalOpen = false;
                this.modalResult = r;
                this.say(`Modal: ${r}`);
            }
        }
        ui.end();
    }
    say(msg) { this.toastMsg = msg; this.toastLife = 1.6; }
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
    game.start({ update: (dt) => d.update(dt), hitTest: () => undefined });
    Object.defineProperty(d, 'locale', { get() { return d.i18n.locale; } });
    d.titleText = () => d.i18n.t('title');
    window.__uidemo = d;
}
main().catch(e => { console.error(e); document.body.innerHTML = `<pre style="color:#f66;padding:20px">${e}</pre>`; });
//# sourceMappingURL=ui-demo.js.map