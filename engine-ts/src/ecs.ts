// A tiny typed ECS: entities are plain records with an id and a component bag. No marshal — the
// whole world is TypeScript objects the renderer reads directly.
import type { Vec2 } from './types.js';

export type EntityId = number;

export interface Transform {
  pos: Vec2;
  /** world rotation in radians */
  rot?: number;
  /** scale, default 1 */
  scale?: number;
  /** parent entity id (position becomes relative) */
  parent?: EntityId;
}

export interface Sprite {
  kind: 'sprite';
  /** named texture from the atlas (optional; if absent the entity draws a shape) */
  texture?: string;
  tint: number;
  w: number;
  h: number;
  /** corner radius; radius >= w/2 on a square = circle */
  radius: number;
  alpha: number;
  z: number;
  /** animation: frames in a horizontal strip */
  frames?: number;
  fps?: number;
  frameTime?: number;
  frame?: number;
}

export interface TextComp {
  kind: 'text';
  content: string;
  size: number;
  color: number;
  anchorX: number;
  anchorY: number;
  alpha: number;
  z: number;
  bold?: boolean;
  /** text alignment for multiline/width boxes: 'left' | 'center' | 'right' (default left) */
  align?: 'left' | 'center' | 'right';
}

export interface Tag { tags: Set<string>; }

export interface Entity {
  id: EntityId;
  name?: string;
  transform: Transform;
  sprite?: Sprite;
  text?: TextComp;
  tags: Set<string>;
  /** arbitrary user data for game logic */
  data: Record<string, unknown>;
  alive: boolean;
}

let nextId = 1;

export class World {
  readonly entities = new Map<EntityId, Entity>();
  private order: EntityId[] = [];

  spawn(opts: { name?: string; tags?: string[] } = {}): Entity {
    const e: Entity = {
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

  despawn(e: Entity) {
    e.alive = false;
    this.entities.delete(e.id);
    const i = this.order.indexOf(e.id);
    if (i >= 0) this.order.splice(i, 1);
  }

  /** Iterate live entities in spawn order. */
  *iterate(): IterableIterator<Entity> {
    for (const id of this.order) {
      const e = this.entities.get(id);
      if (e && e.alive) yield e;
    }
  }

  byTag(tag: string): Entity[] {
    const out: Entity[] = [];
    for (const e of this.iterate()) if (e.tags.has(tag)) out.push(e);
    return out;
  }

  count(): number { return this.entities.size; }

  /** Resolve world position (applies parent chain). */
  worldPos(e: Entity): Vec2 {
    let x = e.transform.pos.x, y = e.transform.pos.y;
    let p = e.transform.parent;
    let guard = 0;
    while (p !== undefined && guard++ < 64) {
      const pe = this.entities.get(p);
      if (!pe) break;
      x += pe.transform.pos.x; y += pe.transform.pos.y;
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
export function sprite(o: Partial<Sprite> & { w: number; h: number }): Sprite {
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

export function text(content: string, o: Partial<TextComp> = {}): TextComp {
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
