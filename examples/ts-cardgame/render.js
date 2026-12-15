// PixiJS bridge: keeps one display object per entity and syncs transform + appearance each frame.
// This is the ONLY place that touches Pixi — the rest of the engine is plain data, so game logic and
// rendering share the same runtime (no marshal).
import { Assets, Container, Graphics, Rectangle, Sprite, Text, Texture } from 'pixi.js';
import { advanceFrame } from './logic.js';
export class Renderer {
    app;
    world;
    displays = new Map();
    /** name -> Texture (single frame) */
    atlas = new Map();
    /** name -> array of Texture (animation strip frames) for animated entries */
    atlasFrames = new Map();
    /** name -> fps for animated entries */
    animFps = new Map();
    atlasSource;
    constructor(app) {
        this.app = app;
        this.world = new Container();
        this.world.sortableChildren = true;
        app.stage.addChild(this.world);
    }
    /**
     * Register an atlas: an image plus a frame table keyed by name. A frame with `strip: N` is a
     * horizontal animation of N cells (each `w` wide); it gets expanded into N precomputed textures.
     */
    async loadAtlas(imageUrl, frames) {
        const tex = await Assets.load(imageUrl);
        this.atlasSource = tex.source;
        for (const [name, f] of Object.entries(frames)) {
            const strip = f.strip ?? 1;
            if (strip > 1) {
                const list = [];
                for (let i = 0; i < strip; i++) {
                    list.push(new Texture({ source: tex.source, frame: new Rectangle(f.x + i * f.w, f.y, f.w, f.h) }));
                }
                this.atlasFrames.set(name, list);
                this.animFps.set(name, f.fps ?? 8);
                this.atlas.set(name, list[0]); // base texture = first frame
            }
            else {
                this.atlas.set(name, new Texture({ source: tex.source, frame: new Rectangle(f.x, f.y, f.w, f.h) }));
            }
        }
    }
    hasFrame(name) { return this.atlas.has(name); }
    isAnimated(name) { return this.atlasFrames.has(name); }
    /** Number of frames registered for an animated atlas entry (1 if not animated). */
    frameCount(name) { return this.atlasFrames.get(name)?.length ?? 1; }
    /** Advance every animated entity's `sprite.frame` by dt. Called once per fixed tick. */
    advance(world, dt) {
        for (const e of world.iterate()) {
            const s = e.sprite;
            if (!s || !s.texture)
                continue;
            const fps = s.fps ?? this.animFps.get(s.texture) ?? 0;
            const count = s.frames ?? this.frameCount(s.texture);
            if (count <= 1 || fps <= 0)
                continue;
            const r = advanceFrame(s.frame ?? 0, s.frameTime ?? 0, dt, fps, count);
            s.frame = r.frame;
            s.frameTime = r.frameTime;
        }
    }
    dispose(id) {
        const d = this.displays.get(id);
        if (d) {
            this.world.removeChild(d.obj);
            d.obj.destroy({ children: true });
            this.displays.delete(id);
        }
    }
    sync(world) {
        const seen = new Set();
        for (const e of world.iterate()) {
            seen.add(e.id);
            this.syncEntity(e, world);
        }
        // drop displays for despawned entities
        for (const id of this.displays.keys())
            if (!seen.has(id))
                this.dispose(id);
    }
    syncEntity(e, world) {
        // choose display kind
        const wantKind = e.text ? 'text' : (e.sprite?.texture && this.atlas.has(e.sprite.texture)) ? 'sprite' : 'shape';
        const wantTex = e.sprite?.texture;
        let d = this.displays.get(e.id);
        if (d && (d.kind !== wantKind || (wantKind === 'sprite' && d.tex !== wantTex))) {
            this.dispose(e.id);
            d = undefined;
        }
        if (!d) {
            d = this.createDisplay(e, wantKind, wantTex);
            this.displays.set(e.id, d);
            this.world.addChild(d.obj);
        }
        const pos = world.worldPos(e);
        d.obj.x = pos.x;
        d.obj.y = pos.y;
        d.obj.rotation = e.transform.rot ?? 0;
        const sc = e.transform.scale ?? 1;
        d.obj.scale.set(sc);
        const z = e.text ? e.text.z : (e.sprite?.z ?? 0);
        d.obj.zIndex = z;
        d.obj.alpha = e.text ? e.text.alpha : (e.sprite?.alpha ?? 1);
        if (d.kind === 'text' && e.text) {
            const t = d.obj;
            if (t.text !== e.text.content)
                t.text = e.text.content;
            t.style.fontSize = e.text.size;
            t.style.fill = e.text.color;
            t.style.fontWeight = e.text.bold ? '700' : '400';
            if (e.text.align)
                t.style.align = e.text.align;
            t.anchor.set(e.text.anchorX, e.text.anchorY);
            t.visible = e.text.content.length > 0;
        }
        else if (d.kind === 'sprite' && e.sprite) {
            const s = d.obj;
            s.width = e.sprite.w;
            s.height = e.sprite.h;
            s.tint = e.sprite.tint;
            // animated: swap to the current frame texture when the frame index changed
            const frames = wantTex ? this.atlasFrames.get(wantTex) : undefined;
            if (frames && frames.length > 1) {
                const f = (e.sprite.frame ?? 0) % frames.length;
                if (d.frame !== f) {
                    s.texture = frames[f];
                    d.frame = f;
                }
            }
            s.visible = e.sprite.w > 0.5 && e.sprite.h > 0.5;
        }
        else if (e.sprite) {
            // shape: rounded rect / circle
            const g = d.obj;
            const { w, h, tint, radius } = e.sprite;
            if (w !== d.w || h !== d.h) { // rebuild only when size changes (cheap)
                g.clear();
                d.w = w;
                d.h = h;
                if (w > 0.5) {
                    if (radius > 0 && Math.abs(w - h) < 1.5 && radius >= w / 2 - 0.5) {
                        g.circle(0, 0, w / 2).fill(tint);
                    }
                    else if (radius > 0) {
                        g.roundRect(-w / 2, -h / 2, w, h, radius).fill(tint);
                    }
                    else {
                        g.rect(-w / 2, -h / 2, w, h).fill(tint);
                    }
                }
            }
            else {
                // fast path: rebuild fill if tint changed
                if (d.obj instanceof Graphics && g._lastTint !== tint) {
                    g.clear();
                    g._lastTint = tint;
                    if (w > 0.5) {
                        if (radius > 0 && Math.abs(w - h) < 1.5 && radius >= w / 2 - 0.5)
                            g.circle(0, 0, w / 2).fill(tint);
                        else if (radius > 0)
                            g.roundRect(-w / 2, -h / 2, w, h, radius).fill(tint);
                        else
                            g.rect(-w / 2, -h / 2, w, h).fill(tint);
                    }
                }
            }
            g.visible = w > 0.5 && h > 0.5;
        }
    }
    createDisplay(e, kind, tex) {
        if (kind === 'text' && e.text) {
            const t = new Text(e.text.content, {
                fontFamily: 'DejaVu Sans, sans-serif', fontSize: e.text.size, fill: e.text.color,
            });
            t.anchor.set(e.text.anchorX, e.text.anchorY);
            return { obj: t, kind: 'text' };
        }
        if (kind === 'sprite' && tex) {
            const texture = this.atlas.get(tex);
            const s = new Sprite(texture);
            s.anchor.set(0.5);
            return { obj: s, kind: 'sprite', tex, frame: 0 };
        }
        return { obj: new Graphics(), kind: 'shape' };
    }
    screenToWorld(sx, sy) {
        return { x: sx, y: sy };
    }
}
//# sourceMappingURL=render.js.map