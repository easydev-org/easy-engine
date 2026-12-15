// Scene (de)serialization: snapshot a World to plain JSON and rebuild it. Useful for saving a level,
// exporting from an editor, or sending a scene across the wire. Round-trips transform/sprite/text/
// tags/data; parent links are preserved by index.
import { World, sprite, text, type Entity } from './ecs.js';

export interface SceneJSON {
  version: 1;
  entities: EntityJSON[];
}

interface EntityJSON {
  id: number;
  name?: string;
  parentIndex?: number;
  x: number;
  y: number;
  rot?: number;
  scale?: number;
  sprite?: {
    texture?: string; tint: number; w: number; h: number;
    radius: number; alpha: number; z: number;
    frames?: number; fps?: number;
  };
  text?: {
    content: string; size: number; color: number;
    anchorX: number; anchorY: number; alpha: number; z: number; bold?: boolean;
  };
  tags?: string[];
  data?: Record<string, unknown>;
}

export function serialize(world: World, opts: { excludeTag?: string } = {}): SceneJSON {
  let ents: Entity[] = [...world.iterate()];
  if (opts.excludeTag) ents = ents.filter(e => !e.tags.has(opts.excludeTag!));
  const indexOf = new Map<number, number>();
  ents.forEach((e, i) => indexOf.set(e.id, i));

  const out: EntityJSON[] = ents.map((e) => {
    const j: EntityJSON = { id: e.id, x: e.transform.pos.x, y: e.transform.pos.y };
    if (e.name !== undefined) j.name = e.name;
    if (e.transform.rot) j.rot = e.transform.rot;
    if (e.transform.scale && e.transform.scale !== 1) j.scale = e.transform.scale;
    if (e.transform.parent !== undefined) {
      const pi = indexOf.get(e.transform.parent);
      if (pi !== undefined) j.parentIndex = pi;
    }
    if (e.sprite) {
      j.sprite = {
        tint: e.sprite.tint, w: e.sprite.w, h: e.sprite.h,
        radius: e.sprite.radius, alpha: e.sprite.alpha, z: e.sprite.z,
      };
      if (e.sprite.texture !== undefined) j.sprite.texture = e.sprite.texture;
      if (e.sprite.frames !== undefined) j.sprite.frames = e.sprite.frames;
      if (e.sprite.fps !== undefined) j.sprite.fps = e.sprite.fps;
    }
    if (e.text) {
      j.text = {
        content: e.text.content, size: e.text.size, color: e.text.color,
        anchorX: e.text.anchorX, anchorY: e.text.anchorY, alpha: e.text.alpha, z: e.text.z,
      };
      if (e.text.bold) j.text.bold = true;
    }
    if (e.tags.size) j.tags = [...e.tags];
    const dataKeys = Object.keys(e.data);
    if (dataKeys.length) {
      const d: Record<string, unknown> = {};
      for (const k of dataKeys) d[k] = e.data[k];
      j.data = d;
    }
    return j;
  });
  return { version: 1, entities: out };
}

export function deserialize(world: World, scene: SceneJSON, opts: { keepTag?: string } = {}): Entity[] {
  // clear only entities that are NOT protected by keepTag (so UI pools survive a scene restore)
  if (opts.keepTag) {
    for (const e of [...world.iterate()]) if (!e.tags.has(opts.keepTag)) world.despawn(e);
  } else {
    world.clear();
  }
  const created: Entity[] = [];
  for (const j of scene.entities) {
    const e = world.spawn({ name: j.name, tags: j.tags });
    e.transform.pos.x = j.x; e.transform.pos.y = j.y;
    if (j.rot) e.transform.rot = j.rot;
    if (j.scale && j.scale !== 1) e.transform.scale = j.scale;
    if (j.sprite) {
      e.sprite = sprite({
        w: j.sprite.w, h: j.sprite.h, tint: j.sprite.tint,
        radius: j.sprite.radius, alpha: j.sprite.alpha, z: j.sprite.z,
        texture: j.sprite.texture, frames: j.sprite.frames, fps: j.sprite.fps,
      });
    }
    if (j.text) {
      e.text = text(j.text.content, {
        size: j.text.size, color: j.text.color,
        anchorX: j.text.anchorX, anchorY: j.text.anchorY,
        alpha: j.text.alpha, z: j.text.z, bold: j.text.bold,
      });
    }
    if (j.data) Object.assign(e.data, j.data);
    created.push(e);
  }
  // resolve parents after all entities exist
  scene.entities.forEach((j, i) => {
    if (j.parentIndex !== undefined) {
      const parent = created[j.parentIndex];
      if (parent) created[i]!.transform.parent = parent.id;
    }
  });
  return created;
}
