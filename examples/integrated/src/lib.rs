//! Integrated phase-1 demo: **engine-core ECS + scene DSL (declarative Lua data) + Lua behaviour
//! in ONE wasm module**, rendered by PixiJS. The `.scene` is Lua data (`prefab`/`entity`/`scene`
//! are Lua function-call sugar). Rust spawns entities/components into `engine_core::World`. Each
//! tick: Rust integrates transforms, then each entity's Script `update(e, dt)` runs in Lua. JS reads
//! the world and draws it with PixiJS.

use engine_core::{Body, Input, Script, Sprite, Transform, Vec2, World};
use mlua::{Lua, Variadic};
// wasm32-wasip1 here is single-threaded. Use plain statics with unsafe access (no thread_local,
// whose init path was hanging under wasip1's std). Sound because the module is single-threaded.
static mut WORLD: Option<World> = None;
static mut LUA: Option<Lua> = None;
static mut OUT: Vec<u8> = Vec::new();
static mut TEXBUF: Vec<u8> = Vec::new();

fn with_world<R>(f: impl FnOnce(&mut World) -> R) -> R {
    unsafe {
        if WORLD.is_none() {
            WORLD = Some(World::new());
        }
        f(WORLD.as_mut().unwrap())
    }
}

// Prelude giving the declarative DSL its sugar. Entities self-register into __entities.
const DSL_PRELUDE: &str = r#"
local prefabs = {}
__entities = {}
function prefab(name, c) prefabs[name] = c end
function scene(name, body) if body then body() end end
function entity(name, c)
  local from = c.from
  if from then
    local base = prefabs[from] or {}
    local m = {}
    for k, v in pairs(base) do m[k] = v end
    for k, v in pairs(c) do if k ~= "from" then m[k] = v end end
    c = m
  end
  table.insert(__entities, { name = name, components = c })
end
"#;

fn make_lua() -> Lua {
    let lua = Lua::new();
    lua.load(DSL_PRELUDE).exec().expect("dsl prelude");
    let _ = lua.globals().set("get_x", lua.create_function(|_, e: u32| {
        Ok(with_world(|w| w.transform(e).map(|t| t.pos.x as f64).unwrap_or(0.0)))
    }).unwrap());
    let _ = lua.globals().set("get_vx", lua.create_function(|_, e: u32| {
        Ok(with_world(|w| w.transform(e).map(|t| t.vel.x as f64).unwrap_or(0.0)))
    }).unwrap());
    let _ = lua.globals().set("set_vx", lua.create_function(|_, (e, v): (u32, f64)| {
        with_world(|w| { if let Some(t) = w.transform_mut(e) { t.vel.x = v as f32; } });
        Ok(())
    }).unwrap());
    // input: host calls set_input(l,r,u,d,action) each frame
    let _ = lua.globals().set("set_input", lua.create_function(|_, (l, r, u, d, a): (bool, bool, bool, bool, bool)| {
        with_world(|w| { w.input = Input { left: l, right: r, up: u, down: d, action: a }; });
        Ok(())
    }).unwrap());
    // contact query: did entity e this tick touch anything tagged `tag`?
    let _ = lua.globals().set("touching", lua.create_function(|_, (e, tag): (u32, String)| {
        Ok(with_world(|w| w.contacts.iter().any(|c| (c.a == e || c.b == e) && (c.a_tag == tag || c.b_tag == tag))))
    }).unwrap());
    // scale an entity's sprite (s=0 hides it). Keeps the Texture; just resizes.
    let _ = lua.globals().set("set_scale", lua.create_function(|_, (e, s): (u32, f64)| {
        with_world(|w| {
            if let Some(sp) = w.sprite_mut(e) {
                // store scale in frame field? no: multiply w/h toward 0/1 by using base sizes cached.
                sp.w = (sp.w * s as f32).max(0.0);
                sp.h = (sp.h * s as f32).max(0.0);
            }
        });
        Ok(())
    }).unwrap());
    let _ = lua.globals().set("print", lua.create_function(|_, args: Variadic<mlua::Value>| {
        let mut buf = String::new();
        for (k, v) in args.iter().enumerate() { if k > 0 { buf.push('\t'); } buf.push_str(&v.to_string()?); }
        buf.push('\n');
        unsafe { OUT.extend_from_slice(buf.as_bytes()); }
        Ok(())
    }).unwrap());
    lua
}

// entity -> compiled update function (kept in the Lua registry via a table).
// We store per-entity update chunks in a Lua table `__updates[e]`.

/// Load a `.scene` (Lua data). Inline `Script { update = "…" }` bodies are compiled per entity.
/// Returns entity count, or -1 on error.
#[no_mangle]
pub extern "C" fn load_scene(p: *const u8, len: usize) -> i64 {
    let src = unsafe { core::slice::from_raw_parts(p, len) };
    let code = core::str::from_utf8(src).unwrap_or("");
    
    unsafe { OUT.clear(); }
    let lua = make_lua();
    if lua.load(code).exec().is_err() {
        
        return -1;
    }
    
    let ents: mlua::Table = match lua.globals().get("__entities") { Ok(t) => t, Err(_) => return -1 };
    let updates = lua.create_table().unwrap();
    let mut spawned = 0i64;
    with_world(|w| { *w = World::new(); });
    for pair in ents.sequence_values::<mlua::Table>() {
        let e_desc = match pair { Ok(t) => t, Err(_) => continue };
        let comps: mlua::Table = e_desc.get("components").unwrap_or_else(|_| lua.create_table().unwrap());
        let e = with_world(|w| w.spawn());
        if let Ok(t) = comps.get::<mlua::Table>("Transform") {
            let x: f32 = t.get("x").unwrap_or(0.0);
            let y: f32 = t.get("y").unwrap_or(0.0);
            let vx: f32 = t.get("vx").unwrap_or(0.0);
            let vy: f32 = t.get("vy").unwrap_or(0.0);
            with_world(|w| w.attach_transform(e, Transform { pos: Vec2::new(x, y), vel: Vec2::new(vx, vy) }));
        }
        if let Ok(s) = comps.get::<mlua::Table>("Sprite") {
            let texture: String = s.get("texture").unwrap_or_default();
            let tint: u64 = s.get("tint").unwrap_or(0xffffff);
            let sw: f32 = s.get("w").unwrap_or(32.0);
            let sh: f32 = s.get("h").unwrap_or(32.0);
            with_world(|w| w.attach_sprite(e, Sprite { texture, tint: tint as u32, w: sw, h: sh, frame: 0 }));
        }
        if let Ok(sc) = comps.get::<mlua::Table>("Script") {
            let on_update: String = sc.get("on_update").unwrap_or_else(|_| "update".into());
            // inline behaviour body -> a function(e, dt)
            if let Ok(body) = sc.get::<String>("update") {
                let chunk = format!("return function(e, dt)\n{}\nend", body);
                if let Ok(f) = lua.load(&chunk).eval::<mlua::Function>() {
                    let _ = updates.set(e as u32, f);
                }
            }
            with_world(|w| w.attach_script(e, Script { source: String::new(), on_update }));
        }
        if let Ok(b) = comps.get::<mlua::Table>("Body") {
            let radius: f32 = b.get("radius").unwrap_or(16.0);
            let tag: String = b.get("tag").unwrap_or_default();
            let dynamic: bool = b.get("dynamic").unwrap_or(true);
            let solid: bool = b.get("solid").unwrap_or(!dynamic);
            with_world(|w| w.attach_body(e, Body { radius, tag, dynamic, solid }));
        }
        if comps.contains_key("PlayerController").unwrap_or(false) {
            with_world(|w| w.controlled = Some(e));
        }
        spawned += 1;
    }
    let _ = lua.globals().set("__updates", updates);
    unsafe { LUA = Some(lua); }
    spawned
}

/// Advance one tick: integrate transforms (Rust), then run each entity's update(e, dt) (Lua).
#[no_mangle]
pub extern "C" fn tick(dt: f32) {
    with_world(|w| w.step(dt));
    let hooks = with_world(|w| w.script_hooks());
    unsafe {
        if let Some(lua) = LUA.as_mut() {
            let updates: Option<mlua::Table> = lua.globals().get("__updates").ok();
            if let Some(updates) = updates {
                for (e, _src, _on) in hooks {
                    if let Ok(f) = updates.get::<mlua::Function>(e as u32) {
                        let _ = f.call::<()>((e, dt));
                    }
                }
            }
        }
    }
}

/// wasm export: JS pushes keyboard state each frame.
#[no_mangle]
pub extern "C" fn set_input(l: bool, r: bool, u: bool, d: bool, a: bool) {
    with_world(|w| { w.input = Input { left: l, right: r, up: u, down: d, action: a }; });
}

/// debug: is entity i the player-controlled one?
#[no_mangle]
pub extern "C" fn is_controlled(i: usize) -> u32 {
    with_world(|w| if w.controlled == Some(i as u32) { 1 } else { 0 })
}

fn entity_exists(i: usize) -> bool {
    with_world(|w| (i as u64) < w.entity_count() as u64)
}
#[no_mangle]
pub extern "C" fn body_x(i: usize) -> f32 {
    if !entity_exists(i) { return 0.0; } with_world(|w| w.transform(i as u32).map(|t| t.pos.x)).unwrap_or(0.0)
}
#[no_mangle]
pub extern "C" fn body_y(i: usize) -> f32 {
    if !entity_exists(i) { return 0.0; } with_world(|w| w.transform(i as u32).map(|t| t.pos.y)).unwrap_or(0.0)
}
#[no_mangle]
pub extern "C" fn body_w(i: usize) -> f32 {
    with_world(|w| w.sprite(i as u32).map(|s| s.w)).unwrap_or(32.0)
}
#[no_mangle]
pub extern "C" fn body_h(i: usize) -> f32 {
    with_world(|w| w.sprite(i as u32).map(|s| s.h)).unwrap_or(32.0)
}
#[no_mangle]
pub extern "C" fn body_tint(i: usize) -> u32 {
    with_world(|w| w.sprite(i as u32).map(|s| s.tint)).unwrap_or(0xffffff)
}
#[no_mangle]
pub extern "C" fn body_count() -> usize {
    with_world(|w| w.entity_count())
}
#[no_mangle]
pub extern "C" fn out_ptr() -> *const u8 {
    unsafe { OUT.as_ptr() }
}
#[no_mangle]
pub extern "C" fn out_len() -> usize {
    unsafe { OUT.len() }
}

/// Copy entity `i`'s sprite texture name into a shared buffer; returns its length (0 if none).
/// JS reads the bytes via `tex_ptr()`.
#[no_mangle]
pub extern "C" fn body_tex(i: usize) -> usize {
    let name = with_world(|w| w.sprite(i as u32).map(|s| s.texture.clone())).unwrap_or_default();
    unsafe {
        TEXBUF.clear();
        TEXBUF.extend_from_slice(name.as_bytes());
        TEXBUF.len()
    }
}
#[no_mangle]
pub extern "C" fn tex_ptr() -> *const u8 {
    unsafe { TEXBUF.as_ptr() }
}
