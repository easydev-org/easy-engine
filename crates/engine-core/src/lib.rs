//! `engine-core` — the deterministic, platform-agnostic heart of easy-engine.
//!
//! Design rule: this crate knows **nothing** about browsers, windows, GPUs, files, or the OS.
//! It is a pure state machine: you feed it a fixed timestep and input, it advances the world.
//! That is what makes the *same* simulation run in the web editor, the desktop release, and
//! the Android release — and what makes the web/phone editors able to predict/play the exact
//! same game the player runs.
//!
//! Model (§12.2): entities are ids; components are pure data stored sparsely; systems run in a
//! fixed order. Built-in components are simulated here; a `Script` component is a hook the host
//! (Lua) drives each tick.
#![cfg_attr(not(feature = "std"), no_std)]

extern crate alloc;

use alloc::string::String;
use alloc::vec::Vec;

pub type Scalar = f32;
pub type Entity = u32;

#[derive(Clone, Copy, Debug, PartialEq)]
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
}

/// A script hook: the host binds `source` to a Lua chunk and invokes `on_update` each tick.
#[derive(Clone, Debug)]
pub struct Script {
    pub source: String,
    /// Lua function name to call each tick (default "update").
    pub on_update: String,
}

// ---- entity + component storage ----

#[derive(Clone, Debug, Default)]
pub struct World {
    next: Entity,
    pub transforms: Vec<(Entity, Transform)>,
    pub sprites: Vec<(Entity, Sprite)>,
    pub scripts: Vec<(Entity, Script)>,
    pub tick: u64,
}

impl World {
    pub fn new() -> Self {
        Self::default()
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

    pub fn transform(&self, e: Entity) -> Option<&Transform> {
        self.transforms.iter().find(|(id, _)| *id == e).map(|(_, t)| t)
    }
    pub fn transform_mut(&mut self, e: Entity) -> Option<&mut Transform> {
        self.transforms.iter_mut().find(|(id, _)| *id == e).map(|(_, t)| t)
    }
    pub fn sprite(&self, e: Entity) -> Option<&Sprite> {
        self.sprites.iter().find(|(id, _)| *id == e).map(|(_, s)| s)
    }

    pub fn entity_count(&self) -> usize {
        self.next as usize
    }

    /// Advance exactly one tick of `dt` seconds. Deterministic order:
    /// integrate transforms (Rust), then the host drives scripts (outside this fn), then tick++.
    /// We integrate here; the Script hooks are run by the host with `script_hooks()` so Lua stays
    /// out of this pure crate.
    pub fn step(&mut self, dt: Scalar) {
        for (_, t) in &mut self.transforms {
            t.pos = t.pos.add(t.vel.scaled(dt));
        }
        self.tick = self.tick.wrapping_add(1);
    }

    /// Snapshot of the script hooks to invoke this tick: (entity, source, on_update).
    pub fn script_hooks(&self) -> Vec<(Entity, String, String)> {
        self.scripts
            .iter()
            .map(|(e, s)| (*e, s.source.clone(), s.on_update.clone()))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn step_is_deterministic_and_advances() {
        let mut a = World::new();
        let e = a.spawn();
        a.attach_transform(e, Transform { pos: Vec2::new(0.0, 0.0), vel: Vec2::new(60.0, 0.0) });
        let mut b = a.clone();
        for _ in 0..60 {
            a.step(1.0 / 60.0);
            b.step(1.0 / 60.0);
        }
        assert_eq!(a.tick, 60);
        assert_eq!(a.transform(e).unwrap().pos, b.transform(e).unwrap().pos);
        assert!((a.transform(e).unwrap().pos.x - 60.0).abs() < 1e-3);
    }

    #[test]
    fn components_attach_by_entity() {
        let mut w = World::new();
        let e = w.spawn();
        w.attach_transform(e, Transform { pos: Vec2::new(1.0, 2.0), vel: Vec2::new(0.0, 0.0) });
        w.attach_sprite(e, Sprite { texture: "a.png".into(), tint: 0xff0000, w: 32.0, h: 32.0 });
        w.attach_script(e, Script { source: "s.lua".into(), on_update: "update".into() });
        assert_eq!(w.entity_count(), 1);
        assert_eq!(w.sprite(e).unwrap().texture, "a.png");
        assert_eq!(w.script_hooks().len(), 1);
    }
}
