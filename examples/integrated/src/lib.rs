//! Integrated phase-1 demo: **engine-core + Lua 5.4 in ONE wasm module**, driven from JS + PixiJS.
//!
//! Architecture: Rust owns the deterministic world (positions, tick) AND hosts the Lua script VM.
//! Each tick the world calls a Lua `update(dt)` hook the script defines; the script can read the
//! world (`get_x(i)`) and set velocities (`set_vx(i, v)`) — gameplay logic lives in Lua while the
//! simulation and rendering pipeline stay in Rust. JS reads the world each frame and draws it with
//! PixiJS. This is the "Rust core + script VM + JS renderer" integration over a narrow C ABI.

use mlua::{Lua, Variadic};

const N: usize = 3;

struct Body {
    x: f32,
    vx: f32,
    tint: u32,
}

struct World {
    bodies: [Body; N],
}

static mut WORLD: Option<World> = None;
static mut LUA: Option<Lua> = None;
static mut OUT: Vec<u8> = Vec::new();

fn world() -> &'static mut World {
    unsafe {
        if WORLD.is_none() {
            WORLD = Some(World {
                bodies: [
                    Body { x: 20.0, vx: 60.0, tint: 0xff5a5f },
                    Body { x: 20.0, vx: 90.0, tint: 0x5aff8f },
                    Body { x: 20.0, vx: 120.0, tint: 0x5f8fff },
                ],
            });
        }
        WORLD.as_mut().unwrap()
    }
}

fn make_lua() -> Lua {
    let lua = Lua::new();
    let g = lua.globals();

    let _ = g.set(
        "body_count",
        lua.create_function(|_, ()| Ok(N as i64)).unwrap(),
    );
    let _ = g.set(
        "get_x",
        lua.create_function(|_, i: usize| {
            Ok(world().bodies.get(i).map(|b| b.x as f64).unwrap_or(0.0))
        })
        .unwrap(),
    );
    let _ = g.set(
        "get_vx",
        lua.create_function(|_, i: usize| {
            Ok(world().bodies.get(i).map(|b| b.vx as f64).unwrap_or(0.0))
        })
        .unwrap(),
    );
    let _ = g.set(
        "set_vx",
        lua.create_function(|_, (i, v): (usize, f64)| {
            if let Some(b) = world().bodies.get_mut(i) {
                b.vx = v as f32;
            }
            Ok(())
        })
        .unwrap(),
    );
    let _ = g.set(
        "print",
        lua.create_function(|_, args: Variadic<mlua::Value>| {
            let mut buf = String::new();
            for (k, v) in args.iter().enumerate() {
                if k > 0 {
                    buf.push('\t');
                }
                buf.push_str(&v.to_string()?);
            }
            buf.push('\n');
            unsafe {
                OUT.extend_from_slice(buf.as_bytes());
            }
            Ok(())
        })
        .unwrap(),
    );
    lua
}

/// Load a script that defines `update(dt)`. Returns 0 on success, -1 on error.
#[no_mangle]
pub extern "C" fn load_script(p: *const u8, len: usize) -> i64 {
    let src = unsafe { core::slice::from_raw_parts(p, len) };
    let code = core::str::from_utf8(src).unwrap_or("");
    let lua = make_lua();
    let r = lua.load(code).exec();
    match r {
        Ok(()) => { unsafe { LUA = Some(lua) }; 0 }
        Err(e) => {
            unsafe { OUT.extend_from_slice(format!("lua load error: {}
", e).as_bytes()); }
            -1
        }
    }
}

/// Advance one tick: move bodies in Rust, then run the script's `update(dt)` in Lua.
#[no_mangle]
pub extern "C" fn tick(dt: f32) {
    {
        let w = world();
        for b in &mut w.bodies {
            b.x += b.vx * dt;
            if b.x > 600.0 {
                b.x = 20.0;
            }
        }
    }
    unsafe {
        if let Some(lua) = &LUA {
            if let Ok(update) = lua.globals().get::<mlua::Function>("update") {
                let _ = update.call::<()>(dt);
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn body_x(i: usize) -> f32 {
    world().bodies.get(i).map(|b| b.x).unwrap_or(0.0)
}
#[no_mangle]
pub extern "C" fn body_y(i: usize) -> f32 {
    200.0 + i as f32 * 60.0
}
#[no_mangle]
pub extern "C" fn body_tint(i: usize) -> u32 {
    world().bodies.get(i).map(|b| b.tint).unwrap_or(0)
}
#[no_mangle]
pub extern "C" fn body_count() -> usize {
    N
}
#[no_mangle]
pub extern "C" fn out_ptr() -> *const u8 {
    unsafe { OUT.as_ptr() }
}
#[no_mangle]
pub extern "C" fn out_len() -> usize {
    unsafe { OUT.len() }
}
