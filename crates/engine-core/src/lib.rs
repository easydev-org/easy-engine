//! `engine-core` — the deterministic, platform-agnostic heart of easy-engine.
//!
//! Pure state machine: no browsers/windows/GPUs/files/OS. Feed a fixed timestep + input; it advances.
//! Model (§12.2): entities are ids; components are pure data (sparse); systems run in fixed order.
//! Built-in components are simulated here; a `Script` component is a hook the host (Lua) drives.
#![cfg_attr(not(feature = "std"), no_std)]

extern crate alloc;

use alloc::collections::BTreeMap;
use alloc::string::String;
use alloc::vec::Vec;

pub type Scalar = f32;
pub type Entity = u32;

#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Vec2 {
    pub x: Scalar,
    pub y: Scalar,
}
impl Vec2 {
    pub const fn new(x: Scalar, y: Scalar) -> Self {
        Self { x, y }
    }
    pub fn add(self, o: Vec2) -> Vec2 {
        Vec2::new(self.x + o.x, self.y + o.y)
    }
    pub fn scaled(self, s: Scalar) -> Vec2 {
        Vec2::new(self.x * s, self.y * s)
    }
    pub fn len(self) -> Scalar {
        libm_sqrt(self.x * self.x + self.y * self.y)
    }
    pub fn dist(self, o: Vec2) -> Scalar {
        Vec2::new(self.x - o.x, self.y - o.y).len()
    }
}

// no_std sqrt without pulling libm: Newton's method (deterministic, adequate for gameplay).
fn floor_i32(v: Scalar) -> i32 {
    let t = v as i32;
    if (t as Scalar) > v { t - 1 } else { t }
}

fn libm_sqrt(v: Scalar) -> Scalar {
    if v <= 0.0 {
        return 0.0;
    }
    let mut x = v;
    for _ in 0..20 {
        x = 0.5 * (x + v / x);
    }
    x
}

// ---- components (pure data) ----

#[derive(Clone, Copy, Debug)]
pub struct Transform {
    pub pos: Vec2,
    pub vel: Vec2,
}

#[derive(Clone, Debug)]
pub struct Sprite {
    pub texture: String,
    pub tint: u32,
    pub w: Scalar,
    pub h: Scalar,
    /// current animation frame index (0..frames).
    pub frame: u32,
    /// number of frames in the animation strip (0 or 1 = static).
    pub frames: u32,
    /// playback speed in frames/second (<=0 = static).
    pub fps: Scalar,
    /// seconds accumulated toward the next frame advance.
    pub frame_time: Scalar,
    /// draw order (higher draws on top). Used by the renderer.
    pub z: i32,
    /// 0..1 opacity (1 = opaque). Used by the renderer.
    pub alpha: Scalar,
    /// corner radius for rounded-rect / circle drawing (0 = square). Host draws non-texture plates.
    pub radius: Scalar,
    /// rotation in radians (applied by the renderer). Used for arrows / spinning props.
    pub rot: Scalar,

}
/// A text label (card name, stats, HUD). Rendered by the host via its text backend (PIXI.Text).
#[derive(Clone, Debug)]
pub struct Text {
    pub content: String,
    /// font size in world units (host scales to pixels)
    pub size: Scalar,
    pub color: u32, // 0xRRGGBB
    /// anchor: 0 = left/top, 0.5 = centre, 1 = right/bottom
    pub anchor_x: Scalar,
    pub anchor_y: Scalar,
    pub z: i32,
    /// 0..1 opacity. Used by the renderer.
    pub alpha: Scalar,
}

/// A script hook: the host binds a Lua chunk and invokes `on_update` each tick.
#[derive(Clone, Debug)]
pub struct Script {
    pub source: String,
    pub on_update: String,
}

/// Pointer state for the current tick (set by the host): a tap this frame at world (x,y), with the
/// topmost entity under the point (or u32::MAX), plus drag press/release + current position.
#[derive(Clone, Copy, Debug, Default)]
pub struct Pointer {
    pub x: Scalar,
    pub y: Scalar,
    /// true on the frame a press/click happened
    pub down: bool,
    /// true on the frame a release happened
    pub up: bool,
    /// true while pressed
    pub pressed: bool,
    /// entity under the pointer at press time (u32::MAX = none)
    pub hit: u32,
    /// entity currently under the pointer
    pub over: u32,
}

/// Keyboard input for the current tick (set by the host each frame).
#[derive(Clone, Copy, Debug, Default)]
pub struct Input {
    pub left: bool,
    pub right: bool,
    pub up: bool,
    pub down: bool,
    pub action: bool, // space / tap
}

/// Physics body: a circle collider with a tag (so scripts can react to collisions by tag).
#[derive(Clone, Debug)]
pub struct Body {
    pub radius: Scalar,
    pub tag: String,   // e.g. "player", "coin", "wall"
    pub dynamic: bool, // moves under velocity (true) or static (false)
    pub solid: bool,   // blocks movement of dynamic bodies
    /// Box half-extents. If both > 0 the collider is an axis-aligned box, else a circle of `radius`.
    pub hw: Scalar,
    pub hh: Scalar,
}

impl Body {
    pub fn circle(radius: Scalar, tag: &str, dynamic: bool, solid: bool) -> Body {
        Body { radius, tag: tag.into(), dynamic, solid, hw: 0.0, hh: 0.0 }
    }
    pub fn is_box(&self) -> bool { self.hw > 0.0 && self.hh > 0.0 }
}

/// A grid level. `data` is row-major tile ids (0 = empty). `tile` is the cell size in world units;
/// `origin` is the world position of the grid's top-left. Tiles listed in `solid` block dynamic
/// bodies. Rendered by the host (a `tileset` maps tile ids -> asset ids).
#[derive(Clone, Debug, Default)]
pub struct Tilemap {
    pub cols: u32,
    pub rows: u32,
    pub tile: Scalar,
    pub origin: Vec2,
    pub data: Vec<u32>,
    pub solid: Vec<u32>,
}

impl Tilemap {
    pub fn tile_at(&self, cx: u32, cy: u32) -> u32 {
        if cx >= self.cols || cy >= self.rows { return 0; }
        let i = (cy * self.cols + cx) as usize;
        self.data.get(i).copied().unwrap_or(0)
    }
    pub fn is_solid(&self, cx: u32, cy: u32) -> bool {
        let t = self.tile_at(cx, cy);
        t != 0 && self.solid.contains(&t)
    }
}

/// A collision event recorded this tick: (a, b, a_tag, b_tag). The host exposes these to scripts.
#[derive(Clone, Debug)]
pub struct Contact {
    pub a: Entity,
    pub b: Entity,
    pub a_tag: String,
    pub b_tag: String,
}

/// Compute the separator (normal nx,ny and penetration depth) to push body `a` out of body `b`.
/// Returns None when they don't overlap. Handles circle-circle, circle-box, and box-box (AABB).
/// The normal points from b toward a (the direction a should move).
fn resolve_push(a: &Body, pa: Vec2, b: &Body, pb: Vec2) -> Option<(Scalar, Scalar, Scalar)> {
    match (a.is_box(), b.is_box()) {
        (false, false) => {
            // circle vs circle
            let min = a.radius + b.radius;
            let d = pa.dist(pb);
            if d < min && d > 0.0001 {
                Some(((pa.x - pb.x) / d, (pa.y - pb.y) / d, min - d))
            } else if d <= 0.0001 {
                Some((1.0, 0.0, min))
            } else { None }
        }
        (false, true) => {
            // circle a vs box b: clamp circle center to the box, push along the closest point
            let closest = Vec2::new(
                pa.x.clamp(pb.x - b.hw, pb.x + b.hw),
                pa.y.clamp(pb.y - b.hh, pb.y + b.hh),
            );
            let d = pa.dist(closest);
            if d > 0.0001 {
                if d < a.radius {
                    Some(((pa.x - closest.x) / d, (pa.y - closest.y) / d, a.radius - d))
                } else { None }
            } else {
                // center inside the box: push out along the nearest face
                let dxl = pa.x - (pb.x - b.hw);
                let dxr = (pb.x + b.hw) - pa.x;
                let dyt = pa.y - (pb.y - b.hh);
                let dyb = (pb.y + b.hh) - pa.y;
                let m = dxl.min(dxr).min(dyt).min(dyb);
                if m == dxl { Some((-1.0, 0.0, dxl + a.radius)) }
                else if m == dxr { Some((1.0, 0.0, dxr + a.radius)) }
                else if m == dyt { Some((0.0, -1.0, dyt + a.radius)) }
                else { Some((0.0, 1.0, dyb + a.radius)) }
            }
        }
        (true, false) => {
            // box a vs circle b: symmetric to circle-box, normal points from b toward a
            resolve_push(b, pb, a, pa).map(|(nx, ny, p)| (-nx, -ny, p))
        }
        (true, true) => {
            // AABB vs AABB on each axis
            let dx = pa.x - pb.x;
            let dy = pa.y - pb.y;
            let ox = (a.hw + b.hw) - dx.abs();
            let oy = (a.hh + b.hh) - dy.abs();
            if ox > 0.0 && oy > 0.0 {
                if ox < oy {
                    Some((if dx < 0.0 { -1.0 } else { 1.0 }, 0.0, ox))
                } else {
                    Some((0.0, if dy < 0.0 { -1.0 } else { 1.0 }, oy))
                }
            } else { None }
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct World {
    next: Entity,
    pub transforms: Vec<(Entity, Transform)>,
    pub sprites: Vec<(Entity, Sprite)>,
    pub scripts: Vec<(Entity, Script)>,
    pub bodies: Vec<(Entity, Body)>,
    pub names: Vec<(Entity, String)>,
    pub contacts: Vec<Contact>,
    /// Named game state (score, lives, flags) that scripts can read/write. Deterministic per tick.
    pub state: BTreeMap<String, i64>,
    /// Structured state as opaque JSON strings (server-authored board/hand/etc.). The frontend stores
    /// and renders it; the server is the source of truth. Keys like "board", "hand", "turn".
    pub data: BTreeMap<String, String>,
    /// Parent links (child -> parent). A child's Transform.pos is relative to its parent's world pos.
    pub parents: Vec<(Entity, Entity)>,
    pub input: Input,
    /// entity whose Transform is driven by Input (a "player controller"); None disables.
    pub controlled: Option<Entity>,
    /// Optional world bounds [0,w]x[0,h]; entities (and the player) are clamped inside.
    pub bounds: Option<(Scalar, Scalar)>,
    /// Camera scroll offset applied by the renderer (world point at the top-left of the view).
    pub camera: Vec2,
    /// If set, the camera follows this entity each tick (kept centered), clamped to `bounds`.
    pub camera_target: Option<Entity>,
    /// Grid levels (each a world-space tilemap).
    pub tilemaps: Vec<Tilemap>,
    pub texts: Vec<(Entity, Text)>,
    pub pointer: Pointer,
    /// Viewport size used for camera centering.
    pub view: (Scalar, Scalar),
    pub tick: u64,
}

impl World {
    pub fn new() -> Self {
        let mut w = Self::default();
        w.view = (640.0, 480.0);
        w
    }

    pub fn spawn(&mut self) -> Entity {
        let id = self.next;
        self.next += 1;
        id
    }

    pub fn attach_transform(&mut self, e: Entity, t: Transform) {
        self.transforms.push((e, t));
    }
    pub fn attach_sprite(&mut self, e: Entity, s: Sprite) {
        self.sprites.push((e, s));
    }
    pub fn attach_script(&mut self, e: Entity, s: Script) {
        self.scripts.push((e, s));
    }
    pub fn attach_body(&mut self, e: Entity, b: Body) {
        self.bodies.push((e, b));
    }
    pub fn set_name(&mut self, e: Entity, name: String) {
        self.names.push((e, name));
    }
    pub fn name_of(&self, e: Entity) -> Option<&str> {
        self.names.iter().find(|(id, _)| *id == e).map(|(_, n)| n.as_str())
    }

    /// Remove entity `e` and all of its components. A despawned id is never reused (safe for ids held
    /// by scripts within the same tick).
    pub fn despawn(&mut self, e: Entity) {
        self.transforms.retain(|(id, _)| *id != e);
        self.sprites.retain(|(id, _)| *id != e);
        self.scripts.retain(|(id, _)| *id != e);
        self.bodies.retain(|(id, _)| *id != e);
        self.names.retain(|(id, _)| *id != e);
        self.parents.retain(|(id, p)| *id != e && *p != e);
        self.texts.retain(|(id, _)| *id != e);
        if self.controlled == Some(e) { self.controlled = None; }
    }

    /// Whether entity `e` still exists (was spawned and not despawned).
    pub fn alive(&self, e: Entity) -> bool {
        (e as usize) < self.next as usize && (self.transforms.iter().any(|(id, _)| *id == e)
            || self.sprites.iter().any(|(id, _)| *id == e)
            || self.bodies.iter().any(|(id, _)| *id == e)
            || self.names.iter().any(|(id, _)| *id == e))
    }

    pub fn state_get(&self, key: &str) -> i64 { *self.state.get(key).unwrap_or(&0) }
    pub fn state_add(&mut self, key: &str, delta: i64) {
        let e = self.state.entry(String::from(key)).or_insert(0);
        *e += delta;
    }
    pub fn state_set(&mut self, key: &str, v: i64) {
        self.state.insert(String::from(key), v);
    }

    // structured (JSON) state — server-authored, frontend stores/renders
    pub fn data_get(&self, key: &str) -> &str { self.data.get(key).map(|s| s.as_str()).unwrap_or("") }
    pub fn data_set(&mut self, key: &str, json: &str) { self.data.insert(String::from(key), String::from(json)); }

    /// Number of live entities with a given Body tag (e.g. count remaining coins).
    pub fn count_tag(&self, tag: &str) -> usize {
        self.bodies.iter().filter(|(_, b)| b.tag == tag).count()
    }

    // ---- hierarchy ----
    pub fn attach_text(&mut self, e: Entity, t: Text) { self.texts.push((e, t)); }
    pub fn text(&self, e: Entity) -> Option<&Text> { self.texts.iter().find(|(id, _)| *id == e).map(|(_, t)| t) }
    pub fn text_mut(&mut self, e: Entity) -> Option<&mut Text> { self.texts.iter_mut().find(|(id, _)| *id == e).map(|(_, t)| t) }

    /// Topmost live entity whose sprite/text AABB contains world point (x,y). Used for pointer hit
    /// testing (host can also supply its own hit). Iterates in reverse draw intent.
    pub fn hit_test(&self, x: Scalar, y: Scalar) -> Option<Entity> {
        let mut best: Option<(Entity, i32)> = None;
        for (e, sp) in &self.sprites {
            let p = self.world_pos(*e);
            if (x - p.x).abs() <= sp.w * 0.5 && (y - p.y).abs() <= sp.h * 0.5 {
                match best { Some((_, bz)) if bz > sp.z => {}, _ => best = Some((*e, sp.z)), }
            }
        }
        for (e, tx) in &self.texts {
            let p = self.world_pos(*e);
            if (x - p.x).abs() <= 20.0 && (y - p.y).abs() <= tx.size {
                match best { Some((_, bz)) if bz > tx.z => {}, _ => best = Some((*e, tx.z)), }
            }
        }
        best.map(|(e, _)| e)
    }

    pub fn set_parent(&mut self, child: Entity, parent: Entity) {
        if child == parent { return; }
        // prevent cycles: parent must not be a descendant of child
        let mut cur = parent;
        let mut guard = 0;
        while guard < 256 {
            if cur == child { return; } // would create a cycle
            match self.parent_of(cur) { Some(p) => cur = p, None => break }
            guard += 1;
        }
        self.parents.retain(|(c, _)| *c != child);
        self.parents.push((child, parent));
    }
    pub fn clear_parent(&mut self, child: Entity) {
        self.parents.retain(|(c, _)| *c != child);
    }
    pub fn parent_of(&self, e: Entity) -> Option<Entity> {
        self.parents.iter().find(|(c, _)| *c == e).map(|(_, p)| *p)
    }
    pub fn children_of(&self, p: Entity) -> Vec<Entity> {
        self.parents.iter().filter(|(_, par)| *par == p).map(|(c, _)| *c).collect()
    }

    /// World position of `e`: its local Transform.pos composed with all ancestors' local positions.
    pub fn world_pos(&self, e: Entity) -> Vec2 {
        let mut pos = self.transform(e).map(|t| t.pos).unwrap_or(Vec2::new(0.0, 0.0));
        let mut cur = e;
        let mut guard = 0;
        while let Some(p) = self.parent_of(cur) {
            if let Some(pt) = self.transform(p) { pos = pos.add(pt.pos); }
            cur = p;
            guard += 1;
            if guard > 256 { break; }
        }
        pos
    }

    pub fn transform(&self, e: Entity) -> Option<&Transform> {
        self.transforms.iter().find(|(id, _)| *id == e).map(|(_, t)| t)
    }
    pub fn transform_mut(&mut self, e: Entity) -> Option<&mut Transform> {
        self.transforms.iter_mut().find(|(id, _)| *id == e).map(|(_, t)| t)
    }
    pub fn sprite(&self, e: Entity) -> Option<&Sprite> {
        self.sprites.iter().find(|(id, _)| *id == e).map(|(_, s)| s)
    }
    pub fn sprite_mut(&mut self, e: Entity) -> Option<&mut Sprite> {
        self.sprites.iter_mut().find(|(id, _)| *id == e).map(|(_, s)| s)
    }
    pub fn body_of(&self, e: Entity) -> Option<&Body> {
        self.bodies.iter().find(|(id, _)| *id == e).map(|(_, b)| b)
    }

    pub fn entity_count(&self) -> usize {
        self.next as usize
    }

    /// Advance exactly one tick of `dt`:
    ///   1. input drives the controlled entity's velocity (if any)
    ///   2. integrate transforms
    ///   3. resolve circle collisions (dynamic vs solid), record Contacts
    ///   4. tick++
    /// Script hooks run separately (host calls `script_hooks()`), so Lua stays out of this crate.
    pub fn step(&mut self, dt: Scalar) {
        // 1. input -> player velocity (axis-aligned, normalized speed kept simple here)
        if let Some(e) = self.controlled {
            let (l, r, u, d) = (self.input.left, self.input.right, self.input.up, self.input.down);
            let mut vx = 0.0;
            let mut vy = 0.0;
            if l { vx -= 1.0; }
            if r { vx += 1.0; }
            if u { vy -= 1.0; }
            if d { vy += 1.0; }
            if let Some(t) = self.transform_mut(e) {
                // preserve the magnitude of the entity's declared speed if it set one; default 140
                let speed = 140.0;
                t.vel = Vec2::new(vx * speed, vy * speed);
            }
        }

        // 2. integrate
        for (_, t) in &mut self.transforms {
            t.pos = t.pos.add(t.vel.scaled(dt));
        }

        // 2b. clamp inside world bounds (each entity by its sprite half-size, else its body radius)
        if let Some((bw, bh)) = self.bounds {
            let child_set: alloc::vec::Vec<bool> = {
                let mut v = alloc::vec::Vec::new();
                for (id, _) in &self.transforms { v.push(self.parent_of(*id).is_some()); }
                v
            };
            for (idx, (e, t)) in self.transforms.iter_mut().enumerate() {
                let e = *e;
                if child_set[idx] { continue; } // children follow their parent's world pos

                let half = self.sprites.iter().find(|(id, _)| *id == e)
                    .map(|(_, s)| (s.w * 0.5, s.h * 0.5))
                    .or_else(|| self.bodies.iter().find(|(id, _)| *id == e).map(|(_, b)| (b.radius, b.radius)))
                    .unwrap_or((0.0, 0.0));
                t.pos.x = t.pos.x.clamp(half.0, (bw - half.0).max(half.0));
                t.pos.y = t.pos.y.clamp(half.1, (bh - half.1).max(half.1));
            }
        }

        // 3. collisions: dynamic body vs solid/other -> push out along the minimal axis; record contact.
        //    Supports circle-circle, circle-box, box-box (AABB).
        self.contacts.clear();
        let n = self.bodies.len();
        for i in 0..n {
            let (ea, ba) = (self.bodies[i].0, self.bodies[i].1.clone());
            if !ba.dynamic {
                continue;
            }
            for j in 0..n {
                if i == j {
                    continue;
                }
                let (eb, bb) = (self.bodies[j].0, self.bodies[j].1.clone());
                let pa = self.world_pos(ea);
                let pb = self.world_pos(eb);
                if let Some((nx, ny, push)) = resolve_push(&ba, pa, &bb, pb) {
                    if let Some(t) = self.transform_mut(ea) {
                        t.pos = Vec2::new(t.pos.x + nx * push, t.pos.y + ny * push);
                    }
                    self.contacts.push(Contact { a: ea, b: eb, a_tag: ba.tag.clone(), b_tag: bb.tag.clone() });
                }
            }
        }

        // 3b. dynamic bodies vs solid tiles: treat each overlapping solid tile as an AABB (the
        //     tile cell) and reuse circle/box resolution.
        if !self.tilemaps.is_empty() {
            let tiles = self.tilemaps.clone();
            for bi in 0..self.bodies.len() {
                let (e, b) = (self.bodies[bi].0, self.bodies[bi].1.clone());
                if !b.dynamic { continue; }
                let mut pcenter = self.world_pos(e);
                for tm in &tiles {
                    if tm.tile <= 0.0 { continue; }
                    // body AABB in tile coords (approx by radius/half-extents)
                    let half = if b.is_box() { b.hw.max(b.hh) } else { b.radius };
                    let minx = floor_i32((pcenter.x - half - tm.origin.x) / tm.tile);
                    let maxx = floor_i32((pcenter.x + half - tm.origin.x) / tm.tile);
                    let miny = floor_i32((pcenter.y - half - tm.origin.y) / tm.tile);
                    let maxy = floor_i32((pcenter.y + half - tm.origin.y) / tm.tile);
                    for cy in miny..=maxy {
                        for cx in minx..=maxx {
                            if cx < 0 || cy < 0 { continue; }
                            if !tm.is_solid(cx as u32, cy as u32) { continue; }
                            let cell = Body { radius: 0.0, tag: "tile".into(), dynamic: false, solid: true,
                                hw: tm.tile * 0.5, hh: tm.tile * 0.5 };
                            let cpos = Vec2::new(tm.origin.x + (cx as Scalar) * tm.tile + tm.tile * 0.5,
                                                 tm.origin.y + (cy as Scalar) * tm.tile + tm.tile * 0.5);
                            if let Some((nx, ny, push)) = resolve_push(&b, pcenter, &cell, cpos) {
                                if let Some(t) = self.transform_mut(e) {
                                    t.pos = Vec2::new(t.pos.x + nx * push, t.pos.y + ny * push);
                                }
                                pcenter = self.world_pos(e);
                            }
                        }
                    }
                }
            }
        }

        // 3c. camera follow: center on the target, clamped to the (bounds - view) so the view never
        //     shows past the world edge.
        if let Some(t) = self.camera_target {
            let tp = self.world_pos(t);
            let (vw, vh) = self.view;
            let mut cx = tp.x - vw * 0.5;
            let mut cy = tp.y - vh * 0.5;
            if let Some((bw, bh)) = self.bounds {
                cx = cx.clamp(0.0, (bw - vw).max(0.0));
                cy = cy.clamp(0.0, (bh - vh).max(0.0));
            }
            self.camera = Vec2::new(cx, cy);
        }

        // 4. advance sprite animations (deterministic; frames wrap)
        for (_, sp) in &mut self.sprites {
            if sp.frames > 1 && sp.fps > 0.0 {
                sp.frame_time += dt;
                let step = 1.0 / sp.fps;
                while sp.frame_time >= step {
                    sp.frame_time -= step;
                    sp.frame = (sp.frame + 1) % sp.frames;
                }
            }
        }

        self.tick = self.tick.wrapping_add(1);
    }

    /// Snapshot of the script hooks to invoke this tick.
    pub fn script_hooks(&self) -> Vec<(Entity, String, String)> {
        self.scripts.iter().map(|(e, s)| (*e, s.source.clone(), s.on_update.clone())).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(radius: Scalar, tag: &str, dynamic: bool) -> Body {
        Body { radius, tag: alloc::string::ToString::to_string(tag), dynamic, solid: !dynamic, hw: 0.0, hh: 0.0 }
    }

    #[test]
    fn step_is_deterministic() {
        let mut a = World::new();
        let e = a.spawn();
        a.attach_transform(e, Transform { pos: Vec2::new(0.0, 0.0), vel: Vec2::new(60.0, 0.0) });
        let mut b = a.clone();
        for _ in 0..60 { a.step(1.0 / 60.0); b.step(1.0 / 60.0); }
        assert_eq!(a.transform(e).unwrap().pos, b.transform(e).unwrap().pos);
        assert!((a.transform(e).unwrap().pos.x - 60.0).abs() < 1e-3);
    }

    #[test]
    fn input_drives_controlled_entity() {
        let mut w = World::new();
        let p = w.spawn();
        w.attach_transform(p, Transform { pos: Vec2::new(0.0, 0.0), vel: Vec2::new(0.0, 0.0) });
        w.controlled = Some(p);
        w.input.right = true;
        for _ in 0..10 { w.step(1.0 / 60.0); }
        assert!(w.transform(p).unwrap().pos.x > 0.0, "player should move right");
    }

    #[test]
    fn dynamic_body_is_pushed_out_of_solid_and_contact_recorded() {
        let mut w = World::new();
        let player = w.spawn();
        w.attach_transform(player, Transform { pos: Vec2::new(0.0, 0.0), vel: Vec2::new(0.0, 0.0) });
        w.attach_body(player, body(10.0, "player", true));
        let wall = w.spawn();
        // wall overlapping the player (center distance 5 < 20)
        w.attach_transform(wall, Transform { pos: Vec2::new(5.0, 0.0), vel: Vec2::new(0.0, 0.0) });
        w.attach_body(wall, body(10.0, "wall", false));
        w.step(1.0 / 60.0);
        assert!(!w.contacts.is_empty(), "overlap should record a contact");
        // player pushed away (negative x, since player is left of wall)
        assert!(w.transform(player).unwrap().pos.x < 0.0);
    }

    #[test]
    fn name_set_and_get() {
        let mut w = World::new();
        let e = w.spawn();
        w.set_name(e, "hero".into());
        assert_eq!(w.name_of(e), Some("hero"));
        assert_eq!(w.name_of(99), None);
    }

    #[test]
    fn no_contact_when_far_apart() {
        let mut w = World::new();
        let a = w.spawn();
        w.attach_transform(a, Transform { pos: Vec2::new(0.0, 0.0), vel: Vec2::new(0.0, 0.0) });
        w.attach_body(a, body(5.0, "a", true));
        let b = w.spawn();
        w.attach_transform(b, Transform { pos: Vec2::new(100.0, 0.0), vel: Vec2::new(0.0, 0.0) });
        w.attach_body(b, body(5.0, "b", false));
        w.step(1.0 / 60.0);
        assert!(w.contacts.is_empty(), "far bodies must not touch");
    }

    #[test]
    fn contact_records_tags() {
        let mut w = World::new();
        let p = w.spawn();
        w.attach_transform(p, Transform { pos: Vec2::new(0.0, 0.0), vel: Vec2::new(0.0, 0.0) });
        w.attach_body(p, body(10.0, "player", true));
        let c = w.spawn();
        w.attach_transform(c, Transform { pos: Vec2::new(5.0, 0.0), vel: Vec2::new(0.0, 0.0) });
        w.attach_body(c, body(10.0, "coin", false));
        w.step(1.0 / 60.0);
        assert!(w.contacts.iter().any(|x| x.a_tag == "player" && x.b_tag == "coin"));
    }

    #[test]
    fn multiple_script_hooks_listed_in_order() {
        let mut w = World::new();
        let a = w.spawn();
        let b = w.spawn();
        w.attach_script(a, Script { source: "s1".into(), on_update: "update".into() });
        w.attach_script(b, Script { source: "s2".into(), on_update: "update".into() });
        let hooks = w.script_hooks();
        assert_eq!(hooks.len(), 2);
        assert_eq!(hooks[0].0, a);
        assert_eq!(hooks[1].0, b);
    }

    #[test]
    fn despawn_removes_all_components() {
        let mut w = World::new();
        let e = w.spawn();
        w.attach_transform(e, Transform { pos: Vec2::new(0.0, 0.0), vel: Vec2::new(0.0, 0.0) });
        w.attach_body(e, body(10.0, "coin", false));
        w.set_name(e, "c".into());
        assert!(w.alive(e));
        w.despawn(e);
        assert!(!w.alive(e));
        assert!(w.transform(e).is_none());
        assert!(w.body_of(e).is_none());
        assert_eq!(w.count_tag("coin"), 0);
    }

    #[test]
    fn state_is_named_and_deterministic() {
        let mut w = World::new();
        w.state_add("score", 5);
        w.state_add("score", 3);
        assert_eq!(w.state_get("score"), 8);
        w.state_set("score", 0);
        assert_eq!(w.state_get("score"), 0);
        assert_eq!(w.state_get("missing"), 0);
    }

    #[test]
    fn bounds_clamp_entity_inside() {
        let mut w = World::new();
        w.bounds = Some((640.0, 480.0));
        let e = w.spawn();
        w.attach_transform(e, Transform { pos: Vec2::new(10.0, 10.0), vel: Vec2::new(-500.0, -500.0) });
        w.attach_sprite(e, Sprite { texture: "x".into(), tint: 0, w: 32.0, h: 32.0, frame: 0, frames: 0, fps: 0.0, frame_time: 0.0, z: 0, alpha: 1.0, radius: 0.0, rot: 0.0 });
        w.step(1.0);
        let p = w.transform(e).unwrap().pos;
        assert!(p.x >= 16.0 - 0.001 && p.x <= 640.0, "x clamped: {}", p.x);
        assert!(p.y >= 16.0 - 0.001 && p.y <= 480.0, "y clamped: {}", p.y);
    }

    #[test]
    fn world_pos_composes_hierarchy() {
        let mut w = World::new();
        let parent = w.spawn();
        w.attach_transform(parent, Transform { pos: Vec2::new(100.0, 50.0), vel: Vec2::new(0.0, 0.0) });
        let child = w.spawn();
        w.attach_transform(child, Transform { pos: Vec2::new(10.0, 5.0), vel: Vec2::new(0.0, 0.0) });
        w.set_parent(child, parent);
        let p = w.world_pos(child);
        assert_eq!((p.x, p.y), (110.0, 55.0));
        // move parent -> child world pos follows
        w.transform_mut(parent).unwrap().pos = Vec2::new(200.0, 100.0);
        let p2 = w.world_pos(child);
        assert_eq!((p2.x, p2.y), (210.0, 105.0));
    }

    #[test]
    fn set_parent_rejects_cycles() {
        let mut w = World::new();
        let a = w.spawn();
        let b = w.spawn();
        w.set_parent(b, a); // a -> b
        w.set_parent(a, b); // would cycle; must be ignored
        assert_eq!(w.parent_of(a), None);
        assert_eq!(w.parent_of(b), Some(a));
    }

    #[test]
    fn despawn_clears_parent_links() {
        let mut w = World::new();
        let p = w.spawn();
        let c = w.spawn();
        w.attach_transform(p, Transform { pos: Vec2::new(0.0, 0.0), vel: Vec2::new(0.0, 0.0) });
        w.attach_transform(c, Transform { pos: Vec2::new(0.0, 0.0), vel: Vec2::new(0.0, 0.0) });
        w.set_parent(c, p);
        w.despawn(p);
        assert_eq!(w.parent_of(c), None, "child becomes root when parent is despawned");
    }

    #[test]
    fn animation_advances_and_wraps() {
        let mut w = World::new();
        let e = w.spawn();
        w.attach_sprite(e, Sprite { texture: "a".into(), tint: 0, w: 16.0, h: 16.0,
            frame: 0, frames: 4, fps: 10.0, frame_time: 0.0, z: 0, alpha: 1.0, radius: 0.0, rot: 0.0 });
        // 10 fps -> advance one frame every 0.1s
        for _ in 0..10 { w.step(0.1); } // 1.0s -> 10 frames -> wraps to 2 (0..3)
        let f = w.sprite(e).unwrap().frame;
        assert_eq!(f, 2, "10 advances over 4 frames wraps to 2");
    }

    #[test]
    fn static_sprite_frame_unchanged() {
        let mut w = World::new();
        let e = w.spawn();
        w.attach_sprite(e, Sprite { texture: "a".into(), tint: 0, w: 16.0, h: 16.0,
            frame: 0, frames: 1, fps: 10.0, frame_time: 0.0, z: 0, alpha: 1.0, radius: 0.0, rot: 0.0 });
        for _ in 0..10 { w.step(0.1); }
        assert_eq!(w.sprite(e).unwrap().frame, 0);
    }

    fn box_body(hw: Scalar, hh: Scalar, tag: &str) -> Body {
        Body { radius: 0.0, tag: alloc::string::ToString::to_string(tag), dynamic: false, solid: true, hw, hh }
    }

    #[test]
    fn circle_pushed_out_of_box() {
        let mut w = World::new();
        let p = w.spawn();
        // circle radius 10 at (0,0), overlapping a 40x40 box centered at (15,0)
        w.attach_transform(p, Transform { pos: Vec2::new(0.0, 0.0), vel: Vec2::new(0.0, 0.0) });
        w.attach_body(p, body(10.0, "player", true));
        let b = w.spawn();
        w.attach_transform(b, Transform { pos: Vec2::new(15.0, 0.0), vel: Vec2::new(0.0, 0.0) });
        w.attach_body(b, box_body(20.0, 20.0, "wall"));
        w.step(1.0 / 60.0);
        // player pushed left (negative x) out of the box's left face
        assert!(w.transform(p).unwrap().pos.x < 0.0, "pushed left, got {}", w.transform(p).unwrap().pos.x);
        assert!(w.contacts.iter().any(|c| c.a_tag == "player" && c.b_tag == "wall"));
    }

    #[test]
    fn box_vs_box_separates_on_smallest_axis() {
        let mut w = World::new();
        let a = w.spawn();
        // dynamic box 10x10 centered at (0,0), static box 10x10 at (5,0): overlap mostly on x
        w.attach_transform(a, Transform { pos: Vec2::new(0.0, 0.0), vel: Vec2::new(0.0, 0.0) });
        w.attach_body(a, Body { radius: 0.0, tag: "a".into(), dynamic: true, solid: false, hw: 10.0, hh: 10.0 });
        let b = w.spawn();
        w.attach_transform(b, Transform { pos: Vec2::new(5.0, 0.0), vel: Vec2::new(0.0, 0.0) });
        w.attach_body(b, box_body(10.0, 10.0, "b"));
        w.step(1.0 / 60.0);
        // pushed on x (smaller overlap), toward negative
        assert!(w.transform(a).unwrap().pos.x < 0.0);
    }

    #[test]
    fn camera_follows_and_clamps() {
        let mut w = World::new();
        w.bounds = Some((2000.0, 480.0));
        w.view = (640.0, 480.0);
        let p = w.spawn();
        w.attach_transform(p, Transform { pos: Vec2::new(100.0, 240.0), vel: Vec2::new(0.0, 0.0) });
        w.camera_target = Some(p);
        w.step(1.0 / 60.0);
        // target near left edge -> camera clamped to x=0
        assert_eq!(w.camera.x, 0.0);
        // move target to x=1000 -> camera centers at 1000-320=680
        w.transform_mut(p).unwrap().pos = Vec2::new(1000.0, 240.0);
        w.step(1.0 / 60.0);
        assert!((w.camera.x - 680.0).abs() < 0.01, "camera x {}", w.camera.x);
        // near right edge (1900) -> clamp to bounds-view = 2000-640=1360
        w.transform_mut(p).unwrap().pos = Vec2::new(1990.0, 240.0);
        w.step(1.0 / 60.0);
        assert!((w.camera.x - 1360.0).abs() < 0.01, "camera clamp {}", w.camera.x);
    }

    #[test]
    fn blocked_by_solid_tiles() {
        let mut w = World::new();
        w.bounds = Some((640.0, 480.0));
        // 10x6 grid of 32px tiles at origin (0,0); row 3 (y=96..128) fully solid
        let mut data = alloc::vec![0u32; 10 * 6];
        for cx in 0..10u32 { data[(3 * 10 + cx) as usize] = 1; }
        w.tilemaps.push(Tilemap { cols: 10, rows: 6, tile: 32.0, origin: Vec2::new(0.0, 0.0), data, solid: alloc::vec![1] });
        // player circle r12 just above the solid row, moving down
        let p = w.spawn();
        w.attach_transform(p, Transform { pos: Vec2::new(100.0, 80.0), vel: Vec2::new(0.0, 60.0) });
        w.attach_body(p, body(12.0, "player", true));
        for _ in 0..120 { w.step(1.0 / 60.0); } // 2s of falling
        let y = w.world_pos(p).y;
        // solid row top is y=96; player r12 should stop so bottom (=y+12) <= 96 -> y <= 84
        assert!(y <= 84.0 + 0.5, "player blocked by tiles, y={}", y);
    }

    #[test]
    fn text_attaches_and_hit_tests() {
        let mut w = World::new();
        let e = w.spawn();
        w.attach_transform(e, Transform { pos: Vec2::new(100.0, 100.0), vel: Vec2::new(0.0, 0.0) });
        w.attach_sprite(e, Sprite { texture: "card".into(), tint: 0, w: 80.0, h: 100.0, frame: 0, frames: 0, fps: 0.0, frame_time: 0.0, z: 0, alpha: 1.0, radius: 0.0, rot: 0.0 });
        w.attach_text(e, Text { content: "Fireball".into(), size: 14.0, color: 0xffffff, anchor_x: 0.5, anchor_y: 0.5, z: 1, alpha: 1.0 });
        assert_eq!(w.text(e).unwrap().content, "Fireball");
        // point inside the card sprite AABB hits it
        assert_eq!(w.hit_test(110.0, 95.0), Some(e));
        // point far away hits nothing
        assert_eq!(w.hit_test(400.0, 400.0), None);
        // text_mut edits the label
        w.text_mut(e).unwrap().content = "Frostbolt".into();
        assert_eq!(w.text(e).unwrap().content, "Frostbolt");
    }

    #[test]
    fn despawn_clears_text() {
        let mut w = World::new();
        let e = w.spawn();
        w.attach_text(e, Text { content: "x".into(), size: 12.0, color: 0, anchor_x: 0.0, anchor_y: 0.0, z: 0, alpha: 1.0 });
        w.despawn(e);
        assert!(w.text(e).is_none());
    }

    #[test]
    fn structured_data_state() {
        let mut w = World::new();
        w.data_set("board", r#"[{"id":1,"hp":3},{"id":2,"hp":5}]"#);
        assert!(w.data_get("board").contains("\"hp\":3"));
        assert_eq!(w.data_get("missing"), "");
        // numeric state and structured data coexist
        w.state_add("turn", 1);
        assert_eq!(w.state_get("turn"), 1);
    }

    #[test]
    fn sprite_alpha_and_radius() {
        let mut w = World::new();
        let e = w.spawn();
        w.attach_sprite(e, Sprite { texture: "card".into(), tint: 0x336699, w: 60.0, h: 60.0,
            frame: 0, frames: 0, fps: 0.0, frame_time: 0.0, z: 5, alpha: 0.5, radius: 30.0, rot: 0.0 });
        let sp = w.sprite(e).unwrap();
        assert_eq!(sp.alpha, 0.5);
        assert_eq!(sp.radius, 30.0);
        assert_eq!(sp.tint, 0x336699);
    }
}
