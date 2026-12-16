let nextId = 1;
export class World {
    entities = new Map();
    order = [];
    spawn(opts = {}) {
        const e = {
            id: nextId++,
            name: opts.name,
            transform: { pos: { x: 0, y: 0 } },
            tags: new Set(opts.tags ?? []),
            data: {},
            alive: true,
        };
        this.entities.set(e.id, e);
        this.order.push(e.id);
        return e;
    }
    despawn(e) {
        e.alive = false;
        this.entities.delete(e.id);
        const i = this.order.indexOf(e.id);
        if (i >= 0)
            this.order.splice(i, 1);
    }
    /** Iterate live entities in spawn order. */
    *iterate() {
        for (const id of this.order) {
            const e = this.entities.get(id);
            if (e && e.alive)
                yield e;
        }
    }
    byTag(tag) {
        const out = [];
        for (const e of this.iterate())
            if (e.tags.has(tag))
                out.push(e);
        return out;
    }
    count() { return this.entities.size; }
    /** Resolve world position (applies parent chain). */
    worldPos(e) {
        let x = e.transform.pos.x, y = e.transform.pos.y;
        let p = e.transform.parent;
        let guard = 0;
        while (p !== undefined && guard++ < 64) {
            const pe = this.entities.get(p);
            if (!pe)
                break;
            x += pe.transform.pos.x;
            y += pe.transform.pos.y;
            p = pe.transform.parent;
        }
        return { x, y };
    }
    clear() {
        this.entities.clear();
        this.order = [];
    }
}
// ---- component helpers ----
export function sprite(o) {
    return {
        kind: 'sprite',
        tint: o.tint ?? 0xffffff,
        w: o.w, h: o.h,
        radius: o.radius ?? 0,
        alpha: o.alpha ?? 1,
        z: o.z ?? 0,
        texture: o.texture,
        frames: o.frames, fps: o.fps, frameTime: o.frameTime, frame: o.frame,
    };
}
export function text(content, o = {}) {
    return {
        kind: 'text',
        content,
        size: o.size ?? 14,
        color: o.color ?? 0xffffff,
        anchorX: o.anchorX ?? 0.5,
        anchorY: o.anchorY ?? 0.5,
        alpha: o.alpha ?? 1,
        z: o.z ?? 0,
        bold: o.bold,
        align: o.align,
    };
}
//# sourceMappingURL=ecs.js.map