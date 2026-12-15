//! PoC: the Rust simulation core (compiled to wasm) drives a JS render library through a thin
//! wasm-bindgen boundary. This is the "Rust core + lightweight render library" (path B) shape:
//! Rust owns the simulation; JS owns pixels.

use wasm_bindgen::prelude::*;

/// The JS side provides this object, with a `drawSprite(x, y, tint)` method (standing in for a
/// real render library like PixiJS/OGL). We only declare the shape we call.
#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_name = makeRenderer)]
    fn make_renderer() -> RendererHandle;
}

#[wasm_bindgen]
extern "C" {
    type RendererHandle;

    #[wasm_bindgen(method, js_name = drawSprite)]
    fn draw_sprite(this: &RendererHandle, x: f32, y: f32, tint: u32);
    #[wasm_bindgen(method, js_name = frameCount)]
    fn frame_count(this: &RendererHandle) -> u32;
}

#[wasm_bindgen]
pub struct Game {
    x: f32,
    vx: f32,
    tick: u64,
    r: RendererHandle,
}

#[wasm_bindgen]
impl Game {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Game {
        Game { x: 0.0, vx: 60.0, tick: 0, r: make_renderer() }
    }

    /// One deterministic simulation step (Rust), then hand the resulting position to the JS
    /// renderer. The simulation math never leaves Rust; JS only draws what it is told.
    pub fn step(&mut self, dt: f32) {
        self.x += self.vx * dt;
        self.tick += 1;
        // 0xRRGGBB tint; JS decides how to draw it.
        self.r.draw_sprite(self.x, 0.0, 0x33cc66);
    }

    #[wasm_bindgen(getter)]
    pub fn x(&self) -> f32 {
        self.x
    }
    #[wasm_bindgen(getter)]
    pub fn tick(&self) -> u32 {
        self.tick as u32
    }
    #[wasm_bindgen(getter, js_name = rendererFrames)]
    pub fn renderer_frames(&self) -> u32 {
        self.r.frame_count()
    }
}

impl Default for Game {
    fn default() -> Self {
        Self::new()
    }
}
