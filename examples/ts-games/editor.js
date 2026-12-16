// Visual scene editor built on engine-ts. Drag entities around, edit their properties in a panel,
// add/delete entities, undo/redo, and export the scene as JSON (round-trip with engine-ts scene.ts).
import { Game } from './game.js';
import { sprite, text } from './ecs.js';
import { serialize, deserialize } from './scene.js';
import { Ui, DefaultTheme } from './ui-kit.js';
import { I18n } from './i18n.js';
const W = 800, H = 600;
const PALETTE = [
    { name: 'Rect', tint: 0x5f7f9f, w: 80, h: 80, radius: 8 },
    { name: 'Circle', tint: 0x9f5f7f, w: 70, h: 70, radius: 35 },
    { name: 'Card', tint: 0x6f9f5f, w: 76, h: 104, radius: 10 },
    { name: 'Wide', tint: 0x9f9a5f, w: 140, h: 40, radius: 8 },
    { name: 'Text', tint: 0xffffff, w: 0, h: 0, radius: 0 },
];
class Editor {
    game;
    ui;
    tool = 'select';
    selected;
    paletteIdx = 0;
    dragging = false;
    dragDX = 0;
    dragDY = 0;
    undoStack = [];
    redoStack = [];
    nextName = 1;
    status = '';
    statusLife = 0;
    showExport = false;
    showImport = false;
    /** polite aria-live region announcing selection/count for screen readers */
    statusEl;
    /** visually-hidden DOM dialog mirroring the open canvas modal's role/aria for screen readers */
    dialogEl;
    dialogWasOpen = false;
    prevFocus;
    lastStatus = '';
    i18n = new I18n({
        base: 'en', initial: 'en', storageKey: 'easy-engine:locale',
        tables: {
            en: { select: 'Select', place: 'Place', undo: 'Undo', redo: 'Redo', export: 'Export', import: 'Import', neu: 'New', inspector: 'Inspector', lang: 'Lang', exportTitle: 'Scene JSON (copy or download)', importTitle: 'Import scene JSON', importHint: 'Paste a scene JSON exported from this editor:', copy: 'Copy', close: 'Close', load: 'Load', copied: 'Copied to clipboard', imported: 'Imported {n} entities', newScene: 'New scene', placed: 'Placed {name} via keyboard', selectEntity: 'Select an entity', usePlace: 'or use Place to add one.', name: 'Name', texture: 'Texture', color: 'Color', content: 'Content:', del: 'Delete', entities: '{n} entities', parseErr: 'Parse error: ', radius: 'Radius', alpha: 'Alpha', size: 'Size', textZ: 'Text Z', presets: 'Content presets', statusSelected: 'Selected {name}. {n} entities.', statusNone: 'No selection. {n} entities.' },
            zh: { select: '选择', place: '放置', undo: '撤销', redo: '重做', export: '导出', import: '导入', neu: '新建', inspector: '属性', lang: '语言', exportTitle: '场景 JSON（复制或下载）', importTitle: '导入场景 JSON', importHint: '粘贴此编辑器导出的场景 JSON：', copy: '复制', close: '关闭', load: '载入', copied: '已复制到剪贴板', imported: '已导入 {n} 个实体', newScene: '新场景', placed: '已通过键盘放置 {name}', selectEntity: '选择一个实体', usePlace: '或使用“放置”添加一个。', name: '名称', texture: '贴图', color: '颜色', content: '内容：', del: '删除', entities: '{n} 个实体', parseErr: '解析错误：', radius: '圆角', alpha: '透明度', size: '字号', textZ: '文字层级', presets: '内容预设', statusSelected: '已选择 {name}。共 {n} 个实体。', statusNone: '未选择。共 {n} 个实体。' },
            ar: { select: 'تحديد', place: 'وضع', undo: 'تراجع', redo: 'إعادة', export: 'تصدير', import: 'استيراد', neu: 'جديد', inspector: 'المفتش', lang: 'اللغة', exportTitle: 'JSON المشهد (نسخ أو تنزيل)', importTitle: 'استيراد JSON المشهد', importHint: 'الصق JSON المشهد المصدّر من هذا المحرر:', copy: 'نسخ', close: 'إغلاق', load: 'تحميل', copied: 'تم النسخ إلى الحافظة', imported: 'تم استيراد {n} كائنًا', newScene: 'مشهد جديد', placed: 'تم وضع {name} عبر لوحة المفاتيح', selectEntity: 'حدد كائنًا', usePlace: 'أو استخدم “وضع” لإضافة واحد.', name: 'الاسم', texture: 'النسيج', color: 'اللون', content: 'المحتوى:', del: 'حذف', entities: '{n} كائنًا', parseErr: 'خطأ في التحليل: ', radius: 'نصف القطر', alpha: 'الشفافية', size: 'الحجم', textZ: 'طبقة النص', presets: 'إعدادات المحتوى', statusSelected: 'تم تحديد {name}. {n} كائنًا.', statusNone: 'لا تحديد. {n} كائنًا.' },
            ja: { select: '選択', place: '配置', undo: '元に戻す', redo: 'やり直す', export: 'エクスポート', import: 'インポート', neu: '新規', inspector: 'インスペクタ', lang: '言語', exportTitle: 'シーン JSON（コピーまたはダウンロード）', importTitle: 'シーン JSON をインポート', importHint: 'このエディタでエクスポートしたシーン JSON を貼り付け：', copy: 'コピー', close: '閉じる', load: '読み込み', copied: 'クリップボードにコピーしました', imported: '{n} 個のエンティティをインポートしました', newScene: '新規シーン', placed: 'キーボードで {name} を配置', selectEntity: 'エンティティを選択', usePlace: 'または“配置”で追加します。', name: '名前', texture: 'テクスチャ', color: '色', content: '内容：', del: '削除', entities: '{n} 個のエンティティ', parseErr: '解析エラー：', radius: '角丸', alpha: '透明度', size: 'サイズ', textZ: 'テキスト Z', presets: '内容プリセット', statusSelected: '{name} を選択。エンティティ {n} 個。', statusNone: '未選択。エンティティ {n} 個。' },
            de: { select: 'Auswählen', place: 'Platzieren', undo: 'Rückgängig', redo: 'Wiederholen', export: 'Export', import: 'Import', neu: 'Neu', inspector: 'Inspektor', lang: 'Sprache', exportTitle: 'Szenen-JSON (kopieren oder herunterladen)', importTitle: 'Szenen-JSON importieren', importHint: 'Füge ein aus diesem Editor exportiertes Szenen-JSON ein:', copy: 'Kopieren', close: 'Schließen', load: 'Laden', copied: 'In die Zwischenablage kopiert', imported: '{n} Entitäten importiert', newScene: 'Neue Szene', placed: '{name} per Tastatur platziert', selectEntity: 'Wähle eine Entität', usePlace: 'oder nutze „Platzieren“ zum Hinzufügen.', name: 'Name', texture: 'Textur', color: 'Farbe', content: 'Inhalt:', del: 'Löschen', entities: '{n} Entitäten', parseErr: 'Parse-Fehler: ', radius: 'Radius', alpha: 'Deckkraft', size: 'Größe', textZ: 'Text-Z', presets: 'Inhalts-Vorgaben', statusSelected: '{name} ausgewählt. {n} Entitäten.', statusNone: 'Keine Auswahl. {n} Entitäten.' },
        },
        rtl: ['ar'],
    });
    t(k) { return this.i18n.t(k); }
    cycleLocale() { const o = ['en', 'zh', 'ar', 'ja', 'de']; this.i18n.setLocale(o[(o.indexOf(this.i18n.locale) + 1) % o.length]); }
    importText = '';
    importError = '';
    exportText = '';
    frameNames = ['(shape)'];
    async init() {
        this.ui = new Ui(this.game.world, this.game.input, DefaultTheme, 100);
        this.ui.setScreen(W, H);
        // load the atlas so entities can use sprites (name -> frame)
        try {
            const atlas = await (await fetch('./atlas.json')).json();
            await this.game.renderer.loadAtlas('./' + atlas.image, atlas.frames);
            this.frameNames = ['(shape)', ...Object.keys(atlas.frames)];
        }
        catch { /* no atlas; shapes only */ }
        // seed a demo scene
        this.addEntity('Rect', 300, 200);
        this.addEntity('Card', 420, 220);
        this.pushUndo();
    }
    // ---- history ----
    snapshot() {
        return { scene: serialize(this.game.world, { excludeTag: 'ui' }), selName: this.selected?.name };
    }
    pushUndo() {
        this.undoStack.push(this.snapshot());
        if (this.undoStack.length > 50)
            this.undoStack.shift();
        this.redoStack = [];
    }
    undo() {
        if (this.undoStack.length < 2)
            return;
        // save the CURRENT live state for redo, then drop it and restore the previous snapshot
        this.redoStack.push(this.snapshot());
        this.undoStack.pop();
        const prev = this.undoStack[this.undoStack.length - 1];
        this.restore(prev);
    }
    redo() {
        const next = this.redoStack.pop();
        if (!next)
            return;
        // save the CURRENT live state so undo can come back, then restore the redone state
        this.undoStack.push(this.snapshot());
        this.restore(next);
    }
    restore(s) {
        deserialize(this.game.world, JSON.parse(JSON.stringify(s.scene)), { keepTag: 'ui' });
        this.selected = s.selName ? [...this.game.world.iterate()].find(e => e.name === s.selName) : undefined;
    }
    // ---- entities ----
    addEntity(kind, x, y) {
        const p = PALETTE.find(p => p.name === kind) ?? PALETTE[0];
        const e = this.game.world.spawn({ name: `${kind}${this.nextName++}`, tags: ['entity'] });
        e.transform.pos.x = x;
        e.transform.pos.y = y;
        if (kind === 'Text') {
            e.text = text('Label', { size: 18, color: 0xffffff, anchorX: 0.5, anchorY: 0.5, z: 10 });
            e.sprite = sprite({ w: 0, h: 0, z: 9 });
        }
        else {
            e.sprite = sprite({ w: p.w, h: p.h, tint: p.tint, radius: p.radius, z: 5 });
        }
        this.dispenseCounter();
        return e;
    }
    dispenseCounter() { } // nextName already incremented
    del(e) {
        this.pushUndo();
        this.game.world.despawn(e);
        if (this.selected === e)
            this.selected = undefined;
    }
    // ---- hit test (topmost under point, ignoring UI) ----
    pick(wx, wy) {
        let best;
        let bz = -Infinity;
        for (const e of this.game.world.iterate()) {
            if (e.tags.has('ui'))
                continue; // never pick UI widgets
            if (e.text) {
                if (Math.abs(wx - e.transform.pos.x) <= 40 && Math.abs(wy - e.transform.pos.y) <= 16) {
                    const z = e.text.z;
                    if (z >= bz) {
                        bz = z;
                        best = e;
                    }
                }
            }
            if (e.sprite && e.sprite.w > 0.5) {
                const hw = e.sprite.w / 2, hh = e.sprite.h / 2;
                if (wx >= e.transform.pos.x - hw && wx <= e.transform.pos.x + hw && wy >= e.transform.pos.y - hh && wy <= e.transform.pos.y + hh) {
                    const z = e.sprite.z;
                    if (z >= bz) {
                        bz = z;
                        best = e;
                    }
                }
            }
        }
        return best;
    }
    // ---- frame ----
    /** Mirror the open canvas modal as a DOM dialog element (role=dialog, aria-modal, aria-label). */
    syncDialog() {
        const el = this.dialogEl;
        if (!el)
            return;
        const open = this.showExport || this.showImport;
        if (open && !this.dialogWasOpen) {
            // opening: semantics + focusable buttons + remember prior focus, move focus in
            const label = this.showExport ? this.t('exportTitle') : this.t('importTitle');
            el.hidden = false;
            el.setAttribute('role', 'dialog');
            el.setAttribute('aria-modal', 'true');
            el.setAttribute('aria-label', label);
            el.innerHTML = '';
            const heading = document.createElement('div');
            heading.textContent = label;
            el.appendChild(heading);
            // primary action mirroring the canvas button: Copy (export) or Load (import), then Close
            const primary = document.createElement('button');
            primary.type = 'button';
            if (this.showExport) {
                primary.textContent = this.t('copy');
                primary.dataset.result = 'copy';
                primary.addEventListener('click', () => { navigator.clipboard?.writeText(this.exportText); this.flash(this.t('copied')); });
            }
            else {
                primary.textContent = this.t('load');
                primary.dataset.result = 'load';
                primary.addEventListener('click', () => { this.doImport(); });
            }
            el.appendChild(primary);
            const closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.textContent = this.t('close');
            closeBtn.dataset.result = 'close';
            closeBtn.addEventListener('click', () => this.closeDialog());
            el.appendChild(closeBtn);
            this.prevFocus = document.activeElement;
            primary.focus();
        }
        else if (!open && this.dialogWasOpen) {
            // closing: hide + restore focus
            el.hidden = true;
            el.innerHTML = '';
            el.removeAttribute('role');
            el.removeAttribute('aria-modal');
            el.removeAttribute('aria-label');
            this.prevFocus?.focus?.();
            this.prevFocus = undefined;
        }
        else if (open) {
            // keep the label in sync if the modal changed (export<->import)
            const label = this.showExport ? this.t('exportTitle') : this.t('importTitle');
            el.setAttribute('aria-label', label);
        }
        this.dialogWasOpen = open;
    }
    /** Close whichever canvas modal is open (used by Escape / Close button). */
    closeDialog() { this.showExport = false; this.showImport = false; }
    /** Announce selection + entity count via the aria-live region when it changes. */
    announce() {
        if (!this.statusEl)
            return;
        const n = [...this.game.world.iterate()].filter((e) => !e.tags.has('ui')).length;
        const text = this.selected
            ? this.i18n.t('statusSelected', { name: String(this.selected.name ?? '?'), n })
            : this.i18n.t('statusNone', { n });
        if (text !== this.lastStatus) {
            this.statusEl.textContent = text;
            this.lastStatus = text;
        }
    }
    update(dt) {
        const p = this.game.input.pointer;
        this.announce();
        this.syncDialog();
        this.ui.begin();
        // ---- layout ----
        const panelX = W - 240;
        const toolbarH = 44;
        // ---- toolbar buttons ----
        const tbY = 8;
        let bx = 8;
        if (this.ui.button(bx, tbY, 72, 28, this.t('select'), { fill: this.tool === 'select' ? DefaultTheme.primary : 0x2a3340 }))
            this.tool = 'select';
        bx += 78;
        if (this.ui.button(bx, tbY, 68, 28, this.t('place'), { fill: this.tool === 'place' ? DefaultTheme.primary : 0x2a3340 }))
            this.tool = 'place';
        bx += 74;
        if (this.ui.button(bx, tbY, 56, 28, this.t('undo')))
            this.undo();
        bx += 62;
        if (this.ui.button(bx, tbY, 56, 28, this.t('redo')))
            this.redo();
        bx += 62;
        if (this.ui.button(bx, tbY, 60, 28, this.t('export'), { fill: 0x2f7d4f })) {
            this.exportText = JSON.stringify(serialize(this.game.world, { excludeTag: 'ui' }), null, 2);
            this.showExport = true;
        }
        bx += 66;
        if (this.ui.button(bx, tbY, 60, 28, this.t('import'), { fill: 0x2f5f7d })) {
            this.showImport = true;
            this.importText = '';
        }
        bx += 66;
        if (this.ui.button(bx, tbY, 56, 28, this.t('neu'), { fill: 0x7d3f3f })) {
            this.newScene();
        }
        bx += 62;
        if (this.ui.button(bx, tbY, 64, 28, this.t('lang'), { fill: 0x35507a }))
            this.cycleLocale();
        // ---- palette (left strip) ----
        const palY = toolbarH + 12;
        for (let i = 0; i < PALETTE.length; i++) {
            const it = PALETTE[i];
            const y = palY + i * 54;
            const active = i === this.paletteIdx;
            if (this.ui.button(8, y, 96, 46, it.name, { fill: active ? DefaultTheme.primary : 0x2a3340, size: 13 })) {
                this.paletteIdx = i;
                this.tool = 'place';
            }
        }
        // ---- world interaction (only when pointer is not over UI panels) ----
        const typing = typeof document !== 'undefined' && document.activeElement && document.activeElement.tagName === 'INPUT';
        const overUi = typing || (p.x >= panelX) || (p.x <= 8 && p.y >= palY - 4) || (p.y <= toolbarH) || this.ui.poiOverUi(p.x, p.y);
        if (p.down && !overUi) {
            if (this.tool === 'place') {
                this.pushUndo();
                const e = this.addEntity(PALETTE[this.paletteIdx].name, p.x, p.y);
                this.selected = e;
                this.tool = 'select';
            }
            else {
                const hit = this.pick(p.x, p.y);
                this.selected = hit;
                if (hit) {
                    this.dragDX = p.x - hit.transform.pos.x;
                    this.dragDY = p.y - hit.transform.pos.y;
                    this.dragging = true;
                }
            }
        }
        if (p.pressed && this.dragging && this.selected) {
            this.selected.transform.pos.x = p.x - this.dragDX;
            this.selected.transform.pos.y = p.y - this.dragDY;
        }
        if (p.up && this.dragging) {
            this.dragging = false;
            this.pushUndo();
        }
        // ---- selection outline ----
        if (this.selected) {
            const e = this.selected;
            const w = e.sprite?.w && e.sprite.w > 0.5 ? e.sprite.w : 80;
            const h = e.sprite?.h && e.sprite.h > 0.5 ? e.sprite.h : 32;
            this.ui.panel(e.transform.pos.x - w / 2 - 3, e.transform.pos.y - h / 2 - 3, w + 6, h + 6, { fill: 0x000000, border: 0x5b9bff, alpha: 0.15, z: 60, radius: (e.sprite?.radius ?? 4) + 3 });
        }
        // ---- inspector panel ----
        this.drawInspector(panelX);
        // ---- toast ----
        if (this.statusLife > 0) {
            this.statusLife -= dt;
            this.ui.toast(this.status, this.statusLife, 260, { y: 52, z: 300 });
        }
        // ---- export modal ----
        if (this.showExport) {
            this.ui.rect(0, 0, W, H, { fill: 0x000000, radius: 0, alpha: 0.7, z: 380 });
            this.ui.panel(40, 60, W - 80, H - 120, { z: 380 });
            this.ui.text(W / 2, 84, this.t('exportTitle'), { size: 16, bold: true, anchorX: 0.5, anchorY: 0.5, z: 640 });
            // show a scrollable-ish snippet (first lines)
            const lines = this.exportText.split('\n').slice(0, 22);
            this.ui.text(56, 108, lines.join('\n'), { size: 11, color: 0x9fd39f, anchorX: 0, anchorY: 0, z: 640 });
            if (this.ui.button(W / 2 - 150, H - 92, 140, 36, this.t('copy'), { z: 641 })) {
                navigator.clipboard?.writeText(this.exportText);
                this.flash(this.t('copied'));
            }
            if (this.ui.button(W / 2 + 10, H - 92, 140, 36, this.t('close'), { fill: 0x2a3340, z: 641 }))
                this.showExport = false;
        }
        // ---- import modal ----
        if (this.showImport) {
            this.ui.rect(0, 0, W, H, { fill: 0x000000, radius: 0, alpha: 0.7, z: 380 });
            this.ui.panel(40, 60, W - 80, H - 120, { z: 380 });
            this.ui.text(W / 2, 84, this.t('importTitle'), { size: 16, bold: true, anchorX: 0.5, anchorY: 0.5, z: 640 });
            this.ui.text(56, 104, this.t('importHint'), { size: 12, color: DefaultTheme.textDim, anchorX: 0, anchorY: 0.5, z: 640 });
            this.importText = this.ui.textInput(56, 118, W - 112, 34, this.importText, { id: 'importjson', placeholder: '{"version":1,"entities":[...]}', maxLen: 20000 });
            if (this.importError)
                this.ui.text(56, 160, this.importError, { size: 12, color: 0xff7b72, anchorX: 0, anchorY: 0.5, z: 640 });
            if (this.ui.button(W / 2 - 150, H - 92, 140, 36, this.t('load'), { fill: 0x2f7d4f, z: 641 }))
                this.doImport();
            if (this.ui.button(W / 2 + 10, H - 92, 140, 36, this.t('close'), { fill: 0x2a3340, z: 641 }))
                this.showImport = false;
        }
        this.ui.end();
    }
    doImport() {
        try {
            const parsed = JSON.parse(this.importText);
            if (!parsed || !Array.isArray(parsed.entities))
                throw new Error('missing entities[]');
            this.pushUndo();
            deserialize(this.game.world, parsed, { keepTag: 'ui' });
            this.selected = undefined;
            this.showImport = false;
            this.importError = '';
            this.flash(this.t('imported').replace('{n}', String(parsed.entities.length)));
        }
        catch (err) {
            this.importError = this.t('parseErr') + (err instanceof Error ? err.message : String(err));
        }
    }
    drawInspector(px) {
        this.ui.panel(px, 0, 240, H, { fill: 0x151b24, border: 0x232c38, radius: 0, z: 100 });
        this.ui.text(px + 16, 24, this.t('inspector'), { size: 16, bold: true, anchorX: 0, anchorY: 0.5, z: 600 });
        const e = this.selected;
        if (!e) {
            this.ui.text(px + 16, 60, this.t('selectEntity'), { size: 13, color: DefaultTheme.textDim, anchorX: 0, anchorY: 0.5, z: 600 });
            this.ui.text(px + 16, 84, this.t('usePlace'), { size: 12, color: DefaultTheme.textDim, anchorX: 0, anchorY: 0.5, z: 600 });
            this.ui.text(px + 16, H - 40, this.t('entities').replace('{n}', String([...this.game.world.iterate()].filter(e => !e.tags.has('ui')).length)), { size: 12, color: DefaultTheme.textDim, anchorX: 0, anchorY: 0.5, z: 600 });
            return;
        }
        // name (editable via DOM text input)
        this.ui.text(px + 16, 44, this.t('name'), { size: 12, color: DefaultTheme.textDim, anchorX: 0, anchorY: 0.5, z: 600 });
        const newName = this.ui.textInput(px + 16, 52, 208, 28, e.name ?? '', { id: 'entname', maxLen: 32 });
        if (newName !== (e.name ?? '')) {
            e.name = newName;
        }
        let y = 78;
        y = this.numField(px, y, 'X', () => e.transform.pos.x, v => { e.transform.pos.x = v; }, 1);
        y = this.numField(px, y, 'Y', () => e.transform.pos.y, v => { e.transform.pos.y = v; }, 1);
        if (e.sprite) {
            y = this.numField(px, y, 'W', () => e.sprite.w, v => { e.sprite.w = Math.max(0, v); }, 2);
            y = this.numField(px, y, 'H', () => e.sprite.h, v => { e.sprite.h = Math.max(0, v); }, 2);
            y = this.numField(px, y, this.t('radius'), () => e.sprite.radius, v => { e.sprite.radius = Math.max(0, v); }, 1);
            y = this.numField(px, y, 'Z', () => e.sprite.z, v => { e.sprite.z = Math.round(v); }, 1);
            y = this.numField(px, y, this.t('alpha'), () => e.sprite.alpha, v => { e.sprite.alpha = Math.max(0, Math.min(1, v)); }, 0.05);
            // texture (sprite frame) selector
            if (this.frameNames.length > 1) {
                this.ui.text(px + 16, y, this.t('texture'), { size: 13, anchorX: 0, anchorY: 0.5, z: 600 });
                let ti = Math.max(0, this.frameNames.indexOf(e.sprite.texture ?? '(shape)'));
                const nt = this.ui.dropdown(px + 96, y - 12, 128, 26, this.frameNames, ti, { id: 'tex', z: 601 });
                if (nt !== ti) {
                    e.sprite.texture = nt === 0 ? undefined : this.frameNames[nt];
                    this.pushUndo();
                }
                y += 34;
            }
            // tint swatches
            this.ui.text(px + 16, y, this.t('color'), { size: 13, anchorX: 0, anchorY: 0.5, z: 600 });
            const cols = [0x5f7f9f, 0x9f5f7f, 0x6f9f5f, 0x9f9a5f, 0x9f5f5f, 0x5f9f9f, 0x8b5fff, 0xcccccc];
            cols.forEach((c, i) => {
                const cx = px + 16 + (i % 4) * 50, cy = y + 16 + Math.floor(i / 4) * 34;
                if (this.ui.button(cx, cy, 44, 28, '', { fill: c, radius: 6, z: 601 })) {
                    e.sprite.tint = c;
                    this.pushUndo();
                }
            });
            y += 16 + 2 * 34 + 8;
        }
        if (e.text) {
            y = this.numField(px, y, this.t('size'), () => e.text.size, v => { e.text.size = Math.max(6, v); }, 1);
            y = this.numField(px, y, this.t('textZ'), () => e.text.z, v => { e.text.z = Math.round(v); }, 1);
            this.ui.text(px + 16, y, this.t('content'), { size: 13, anchorX: 0, anchorY: 0.5, z: 600 });
            y += 18;
            this.ui.text(px + 16, y, this.t('presets'), { size: 12, color: DefaultTheme.textDim, anchorX: 0, anchorY: 0.5, z: 600 });
            y += 18;
            // simple text edit via prompt-free cycling through presets (demo editor)
            const presets = ['Label', 'Hello', 'Card', 'Score', '★'];
            for (const s of presets) {
                if (this.ui.button(px + 16 + (presets.indexOf(s) % 3) * 66, y + Math.floor(presets.indexOf(s) / 3) * 34, 60, 28, s, { fill: 0x2a3340, size: 12, z: 601 })) {
                    e.text.content = s;
                    this.pushUndo();
                }
            }
            y += 76;
        }
        // delete
        if (this.ui.button(px + 16, H - 52, 100, 34, this.t('del'), { fill: 0x7d3f3f, z: 601 }))
            this.del(e);
    }
    // numeric field with - / + steppers; returns next y
    numField(px, y, label, get, set, step) {
        this.ui.text(px + 16, y + 4, label, { size: 13, anchorX: 0, anchorY: 0.5, z: 600 });
        this.ui.text(px + 150, y + 4, get().toFixed(step < 1 ? 2 : 0), { size: 13, anchorX: 1, anchorY: 0.5, z: 600, color: 0x9fd3ff });
        if (this.ui.button(px + 158, y - 8, 30, 24, '−', { fill: 0x2a3340, size: 14, z: 601 })) {
            set(get() - step);
            this.pushUndo();
        }
        if (this.ui.button(px + 192, y - 8, 30, 24, '+', { fill: 0x2a3340, size: 14, z: 601 })) {
            set(get() + step);
            this.pushUndo();
        }
        return y + 30;
    }
    newScene() {
        this.pushUndo();
        this.game.world.clear();
        this.selected = undefined;
        this.nextName = 1;
        this.flash(this.t('newScene'));
    }
    flash(msg) { this.status = msg; this.statusLife = 1.6; }
    // keyboard shortcuts
    keys() {
        addEventListener('keydown', (ev) => {
            const mod = ev.ctrlKey || ev.metaKey;
            if (ev.key === 'Delete' || ev.key === 'Backspace') {
                if (this.selected) {
                    this.del(this.selected);
                    ev.preventDefault();
                }
            }
            else if (mod && ev.key.toLowerCase() === 'z') {
                ev.shiftKey ? this.redo() : this.undo();
                ev.preventDefault();
            }
            else if (mod && ev.key.toLowerCase() === 'y') {
                this.redo();
                ev.preventDefault();
            }
            // keyboard PLACE: 'p' adds the current palette entity at a fixed keyboard cursor position
            else if (!mod && (ev.key === 'p' || ev.key === 'P')) {
                this.keyboardPlace();
                ev.preventDefault();
            }
            // cycle palette selection with [ / ] (or , / .)
            else if (ev.key === '[' || ev.key === ',') {
                this.paletteIdx = (this.paletteIdx + PALETTE.length - 1) % PALETTE.length;
                ev.preventDefault();
            }
            else if (ev.key === ']' || ev.key === '.') {
                this.paletteIdx = (this.paletteIdx + 1) % PALETTE.length;
                ev.preventDefault();
            }
            // keyboard nudge of the selected entity (Arrow keys) — the keyboard equivalent of the X/Y steppers
            else if (this.selected && !mod && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight' || ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
                if (ev.shiftKey)
                    this.pushUndo();
                const e = this.selected;
                if (ev.key === 'ArrowLeft')
                    e.transform.pos.x -= 1;
                else if (ev.key === 'ArrowRight')
                    e.transform.pos.x += 1;
                else if (ev.key === 'ArrowUp')
                    e.transform.pos.y -= 1;
                else
                    e.transform.pos.y += 1;
                ev.preventDefault();
            }
        });
    }
    /** Keyboard place: add the current palette entity at a deterministic spot and select it. */
    keyboardPlace() {
        this.pushUndo();
        // place near the cursor's last known world position if available, else a fixed spot
        const p = this.game.input.pointer;
        const x = (p.x > 0 && p.x < W - 240) ? p.x : 360;
        const y = (p.y > 44 && p.y < H - 8) ? p.y : 300;
        const e = this.addEntity(PALETTE[this.paletteIdx].name, x, y);
        this.selected = e;
        this.flash(this.t('placed').replace('{name}', String(e.name ?? '')));
        return e;
    }
}
async function main() {
    const game = await Game.create({ width: W, height: H, background: '#0f141b' });
    const stage = document.getElementById('stage');
    game.mount(stage);
    game.watchResize(stage);
    const ed = new Editor();
    ed.game = game;
    await ed.init();
    ed.keys();
    // accessibility: a polite live region announcing editor selection / entity count
    const sr = document.createElement('div');
    sr.id = 'editor-status';
    sr.setAttribute('role', 'status');
    sr.setAttribute('aria-live', 'polite');
    sr.setAttribute('aria-atomic', 'true');
    sr.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap';
    document.body.appendChild(sr);
    ed.statusEl = sr;
    // accessibility: a visually-hidden DOM dialog mirror exposing role/aria for the canvas modals
    const dlg = document.createElement('div');
    dlg.id = 'editor-dialog';
    dlg.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap';
    dlg.hidden = true;
    document.body.appendChild(dlg);
    ed.dialogEl = dlg;
    dlg.addEventListener('keydown', (e) => {
        if (!ed.dialogEl || ed.dialogEl.hidden)
            return;
        const buttons = Array.from(dlg.querySelectorAll('button'));
        if (e.key === 'Escape') {
            e.preventDefault();
            ed.closeDialog();
            return;
        }
        if (e.key === 'Tab' && buttons.length > 0) {
            e.preventDefault();
            const i = buttons.indexOf(document.activeElement);
            const next = e.shiftKey ? (i <= 0 ? buttons.length - 1 : i - 1) : (i + 1) % buttons.length;
            buttons[next].focus();
        }
    });
    game.start({
        update: (dt) => ed.update(dt),
        // editor does its own picking; disable the default entity hit-test so UI wins
        hitTest: () => undefined,
    });
    window.__editor = {
        get locale() { return ed.i18n.locale; },
        setLocale(l) { return ed.i18n.setLocale(l); },
        cycleLocale() { ed.cycleLocale(); return ed.i18n.locale; },
        /** localized toolbar strings currently in effect */
        labels() { const t = (k) => ed.i18n.t(k); return { select: t('select'), undo: t('undo'), export: t('export'), inspector: t('inspector'), copy: t('copy'), close: t('close'), importTitle: t('importTitle'), newScene: t('newScene'), del: t('del'), radius: t('radius'), alpha: t('alpha'), size: t('size'), textZ: t('textZ'), neu: t('neu'), lang: t('lang'), presets: t('presets') }; },
        get sel() { return ed.selected?.name; },
        selectedPos() { const e = ed.selected; return e ? { x: e.transform.pos.x, y: e.transform.pos.y } : null; },
        statusText() { return ed.statusEl ? (ed.statusEl.textContent || '') : ''; },
        flashText() { return ed.statusLife > 0 ? ed.status : ''; },
        openExport() { ed.exportText = JSON.stringify(serialize(game.world, { excludeTag: 'ui' }), null, 2); ed.showImport = false; ed.showExport = true; },
        openImport() { ed.showExport = false; ed.showImport = true; ed.importText = ''; },
        dialogInfo() { const el = ed.dialogEl; return el && !el.hidden ? { role: el.getAttribute('role'), modal: el.getAttribute('aria-modal'), label: el.getAttribute('aria-label') } : null; },
        focusedButton() { const b = document.activeElement; return b && b.tagName === 'BUTTON' ? (b.textContent || '') : ''; },
        closeDialog() { ed.closeDialog(); },
        get modalState() { return { showImport: ed.showImport, showExport: ed.showExport }; },
        focusInsideDialog() { const el = ed.dialogEl; return !!(el && !el.hidden && el.contains(document.activeElement)); },
        get count() { return game.world.count(); },
        /** count of game entities (UI widgets excluded) */
        entityCount() { return [...game.world.iterate()].filter((e) => !e.tags.has('ui')).length; },
        /** simulate the keyboard place action (also reachable via the real 'p' keydown) */
        placeKey() { return ed.keyboardPlace().name; },
        setPalette(i) { ed.paletteIdx = i; ed.tool = 'place'; },
        /** serialize the current scene (UI entities excluded) — for round-trip tests */
        serialize() { return serialize(game.world, { excludeTag: 'ui' }); },
        ed,
    };
}
main().catch(e => { console.error(e); document.body.innerHTML = `<pre style="color:#f66;padding:20px">${e}</pre>`; });
//# sourceMappingURL=editor.js.map