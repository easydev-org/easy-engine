//! 2D-first proof: the Rust simulation core (wasm) drives **PixiJS** (a real 2D render library).
//!
//! Rust owns the game state (positions, ticks) and decides what to draw each frame; PixiJS owns
//! the pixels. The boundary is a single `drawSprite(id, x, y, tint)` call — exactly the shape a
//! larger engine would use. Swapping the renderer means changing only the JS side.

use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    type Renderer;
    /// Create a PixiJS-backed renderer on the JS side (appends a canvas to <body>).
    #[wasm_bindgen(js_name = createRenderer)]
    fn create_renderer() -> Renderer;
    /// Draw (or move) sprite `id` at (x,y) with an RGB tint.
    #[wasm_bindgen(method, js_name = drawSprite)]
    fn draw_sprite(this: &Renderer, id: u32, x: f32, y: f32, tint: u32);
    /// How many total sprite draws the renderer has performed.
    #[wasm_bindgen(method, js_name = drawnCount)]
    fn drawn_count(this: &Renderer) -> u32;
}

#[derive(Clone, Copy)]
struct Body {
    x: f32,
    vx: f32,
    tint: u32,
}

/// The deterministic world. Rust decides positions; the JS renderer draws them.
#[wasm_bindgen]
pub struct Game {
    bodies: Vec<Body>,
    tick: u64,
    r: Renderer,
}

#[wasm_bindgen]
impl Game {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Game {
        let r = create_renderer();
        let bodies = vec![
            Body { x: 20.0, vx: 60.0, tint: 0xff5a5f },
            Body { x: 20.0, vx: 90.0, tint: 0x5aff8f },
            Body { x: 20.0, vx: 120.0, tint: 0x5f8fff },
        ];
        let mut g = Game { bodies, tick: 0, r };
        g.render();
        g
    }

    /// Advance one deterministic tick and re-render.
    pub fn step(&mut self, dt: f32) {
        for b in &mut self.bodies {
            b.x += b.vx * dt;
            if b.x > 600.0 {
                b.x = 20.0;
            }
        }
        self.tick += 1;
        self.render();
    }

    fn render(&self) {
        for (i, b) in self.bodies.iter().enumerate() {
            self.r.draw_sprite(i as u32, b.x, 200.0 + (i as f32) * 60.0, b.tint);
        }
    }

    #[wasm_bindgen(getter)]
    pub fn tick(&self) -> u32 {
        self.tick as u32
    }
    /// Total draws the renderer has made (3 per rendered frame).
    #[wasm_bindgen(getter, js_name = drawn)]
    pub fn drawn(&self) -> u32 {
        self.r.drawn_count()
    }
}

impl Default for Game {
    fn default() -> Self {
        Self::new()
    }
}
