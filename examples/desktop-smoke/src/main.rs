// Desktop smoke test: run engine-core natively for 1 simulated second headless, print the final
// player position. This is the "desktop release basis": the SAME core that runs in wasm, natively.
use engine_core::{Body, Input, Transform, Vec2, World};

fn main() {
    let mut w = World::new();
    let p = w.spawn();
    w.attach_transform(p, Transform { pos: Vec2::new(100.0, 240.0), vel: Vec2::new(0.0, 0.0) });
    w.attach_body(p, Body { radius: 20.0, tag: "player".into(), dynamic: true, solid: false, hw: 0.0, hh: 0.0 });
    w.controlled = Some(p);
    w.input = Input { right: true, ..Default::default() };
    for _ in 0..60 { w.step(1.0 / 60.0); }
    let x = w.transform(p).unwrap().pos.x;
    println!("desktop headless: tick={} player.x={:.2}", w.tick, x);
    assert!(x > 100.0, "player should have moved right natively");
    println!("PASS: engine-core runs natively (desktop release basis)");
}
