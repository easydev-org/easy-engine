//! `engine-core` — the deterministic, platform-agnostic heart of easy-engine.
//!
//! Design rule: this crate knows **nothing** about browsers, windows, GPUs, files, or the OS.
//! It is a pure state machine: you feed it a fixed timestep and input, it advances the world.
//! That is what makes the *same* simulation run in the web editor, the desktop release, and
//! the Android release — and what makes the web/phone editors able to predict/play the exact
//! same game the player runs.
//!
//! It is `no_std` + `alloc` so it can also be embedded in constrained hosts.
#![cfg_attr(not(feature = "std"), no_std)]

extern crate alloc;

use alloc::vec::Vec;

/// A 64-bit fixed-point-ish scalar (here: plain f32 kept deterministic by avoiding libm-varying
/// ops; a real build would use a fixed-point `Fx` type or integer physics). Kept simple for the PoC.
pub type Scalar = f32;

/// Entity id (generational index would be used in the real ECS; plain u32 for the PoC).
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

/// Per-entity transform + velocity. (PoC subset of a component.)
#[derive(Clone, Copy, Debug)]
pub struct Body {
    pub pos: Vec2,
    pub vel: Vec2,
}

/// The world. All state that the simulation owns.
#[derive(Clone, Debug, Default)]
pub struct World {
    bodies: Vec<Body>,
    /// Monotonic tick count — a deterministic clock shared by all peers.
    pub tick: u64,
}

impl World {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn spawn(&mut self, body: Body) -> Entity {
        let id = self.bodies.len() as Entity;
        self.bodies.push(body);
        id
    }

    pub fn body(&self, e: Entity) -> Option<&Body> {
        self.bodies.get(e as usize)
    }

    pub fn len(&self) -> usize {
        self.bodies.len()
    }

    pub fn is_empty(&self) -> bool {
        self.bodies.is_empty()
    }

    /// Advance the world by exactly one tick of `dt` seconds. Deterministic: the same sequence of
    /// `step(1.0/60.0)` calls on the same starting `World` always yields the same result, on every
    /// platform — this is the property the web editor, desktop and Android builds all rely on.
    pub fn step(&mut self, dt: Scalar) {
        for b in &mut self.bodies {
            b.pos = b.pos.add(b.vel.scaled(dt));
        }
        self.tick = self.tick.wrapping_add(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn step_is_deterministic_and_advances() {
        let mut a = World::new();
        a.spawn(Body { pos: Vec2::new(0.0, 0.0), vel: Vec2::new(60.0, 0.0) });
        let mut b = a.clone();
        for _ in 0..60 {
            a.step(1.0 / 60.0);
            b.step(1.0 / 60.0);
        }
        assert_eq!(a.tick, 60);
        assert_eq!(a.body(0).unwrap().pos, b.body(0).unwrap().pos);
        // 60 units/s for 1s ≈ 60 units.
        assert!((a.body(0).unwrap().pos.x - 60.0).abs() < 1e-3);
    }
}
