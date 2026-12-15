//! Integrated phase-1 demo: **engine-core ECS + scene DSL (declarative Lua data) + Lua behaviour
//! in ONE wasm module**, rendered by PixiJS. The `.scene` is Lua data (`prefab`/`entity`/`scene`
//! are Lua function-call sugar). Rust spawns entities/components into `engine_core::World`. Each
//! tick: Rust integrates transforms, then each entity's Script `update(e, dt)` runs in Lua. JS reads
//! the world and draws it with PixiJS.

use engine_core::{Body, Input, Pointer, Script, Sprite, Text, Tilemap, Transform, Vec2, World};
use mlua::{Lua, Variadic};
// wasm32-wasip1 here is single-threaded. Use plain statics with unsafe access (no thread_local,
// whose init path was hanging under wasip1's std). Sound because the module is single-threaded.
static mut WORLD: Option<World> = None;
static mut LUA: Option<Lua> = None;
static mut OUT: Vec<u8> = Vec::new();
static mut SOUNDS: Vec<String> = Vec::new();
static mut ASSET_ERRORS: Vec<String> = Vec::new();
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
    // real despawn (entity removal)
    let _ = lua.globals().set("despawn", lua.create_function(|_, e: u32| {
        with_world(|w| w.despawn(e)); Ok(())
    }).unwrap());
    let _ = lua.globals().set("alive", lua.create_function(|_, e: u32| {
        Ok(with_world(|w| w.alive(e)))
    }).unwrap());
    // game state (score, lives, flags): host state_get/state_set/state_add + count_tag
    let _ = lua.globals().set("state_get", lua.create_function(|_, k: String| {
        Ok(with_world(|w| w.state_get(&k)))
    }).unwrap());
    let _ = lua.globals().set("state_set", lua.create_function(|_, (k, v): (String, i64)| {
        with_world(|w| w.state_set(&k, v)); Ok(())
    }).unwrap());
    let _ = lua.globals().set("state_add", lua.create_function(|_, (k, d): (String, i64)| {
        with_world(|w| w.state_add(&k, d)); Ok(())
    }).unwrap());
    let _ = lua.globals().set("count_tag", lua.create_function(|_, t: String| {
        Ok(with_world(|w| w.count_tag(&t)) as i64)
    }).unwrap());
    let _ = lua.globals().set("entity_name", lua.create_function(|_, e: u32| {
        Ok(with_world(|w| w.name_of(e).map(|s| s.to_string())).unwrap_or_default())
    }).unwrap());
    let _ = lua.globals().set("set_parent", lua.create_function(|_, (c, p): (u32, u32)| {
        with_world(|w| w.set_parent(c, p)); Ok(())
    }).unwrap());
    let _ = lua.globals().set("world_x", lua.create_function(|_, e: u32| {
        Ok(with_world(|w| w.world_pos(e).x as f64))
    }).unwrap());
    let _ = lua.globals().set("world_y", lua.create_function(|_, e: u32| {
        Ok(with_world(|w| w.world_pos(e).y as f64))
    }).unwrap());
    let _ = lua.globals().set("set_text", lua.create_function(|_, (e, s): (u32, String)| {
        with_world(|w| { if let Some(t) = w.text_mut(e) { t.content = s; } });
        Ok(())
    }).unwrap());
    // ---- dynamic entity authoring for the card game: spawn / position / sprite / text ----
    let _ = lua.globals().set("spawn", lua.create_function(|_, ()| {
        Ok(with_world(|w| w.spawn()))
    }).unwrap());
    let _ = lua.globals().set("set_pos", lua.create_function(|_, (e, x, y): (u32, f64, f64)| {
        with_world(|w| {
            if let Some(t) = w.transform_mut(e) {
                t.pos.x = x as f32; t.pos.y = y as f32;
            } else {
                w.attach_transform(e, Transform { pos: Vec2::new(x as f32, y as f32), vel: Vec2::new(0.0, 0.0) });
            }
        });
        Ok(())
    }).unwrap());
    let _ = lua.globals().set("set_sprite", lua.create_function(|_, (e, tex, w_, h_): (u32, String, f64, f64)| {
        with_world(|w| {
            if let Some(sp) = w.sprite_mut(e) {
                sp.texture = tex; sp.w = w_ as f32; sp.h = h_ as f32;
            } else {
                w.attach_sprite(e, Sprite { texture: tex, tint: 0xffffff, w: w_ as f32, h: h_ as f32,
                    frame: 0, frames: 0, fps: 0.0, frame_time: 0.0, z: 0, alpha: 1.0, radius: 0.0, rot: 0.0 });
            }
        });
        Ok(())
    }).unwrap());
    let _ = lua.globals().set("set_tint", lua.create_function(|_, (e, c): (u32, u32)| {
        with_world(|w| { if let Some(sp) = w.sprite_mut(e) { sp.tint = c; } });
        Ok(())
    }).unwrap());
    let _ = lua.globals().set("set_z", lua.create_function(|_, (e, z): (u32, i32)| {
        with_world(|w| { if let Some(sp) = w.sprite_mut(e) { sp.z = z; } });
        Ok(())
    }).unwrap());
    let _ = lua.globals().set("set_rot", lua.create_function(|_, (e, r): (u32, f64)| {
        with_world(|w| { if let Some(sp) = w.sprite_mut(e) { sp.rot = r as f32; } });
        Ok(())
    }).unwrap());
    let _ = lua.globals().set("set_alpha", lua.create_function(|_, (e, a): (u32, f64)| {
        with_world(|w| { if let Some(sp) = w.sprite_mut(e) { sp.alpha = a as f32; } });
        Ok(())
    }).unwrap());
    let _ = lua.globals().set("set_radius", lua.create_function(|_, (e, r): (u32, f64)| {
        with_world(|w| { if let Some(sp) = w.sprite_mut(e) { sp.radius = r as f32; } });
        Ok(())
    }).unwrap());
    let _ = lua.globals().set("set_text_alpha", lua.create_function(|_, (e, a): (u32, f64)| {
        with_world(|w| { if let Some(t) = w.text_mut(e) { t.alpha = a as f32; } });
        Ok(())
    }).unwrap());
    let _ = lua.globals().set("text_new", lua.create_function(|_, (e, s, size, color): (u32, String, f64, u32)| {
        with_world(|w| {
            w.attach_text(e, Text { content: s, size: size as f32, color, anchor_x: 0.5, anchor_y: 0.5, z: 50, alpha: 1.0 });
        });
        Ok(())
    }).unwrap());
    let _ = lua.globals().set("entity_at", lua.create_function(|_, (x, y): (f64, f64)| {
        Ok(with_world(|w| w.hit_test(x as f32, y as f32).map(|e| e as i64).unwrap_or(-1)))
    }).unwrap());
    // text_show: attach a Text if none, else mutate it in place (avoids duplicate text on reused slots)
    let _ = lua.globals().set("text_show", lua.create_function(|_, (e, str, size, color, z, ax, ay): (u32, String, f64, u32, i32, f64, f64)| {
        with_world(|w| {
            if w.text(e).is_some() {
                if let Some(t) = w.text_mut(e) {
                    t.content = str; t.size = size as f32; t.color = color; t.z = z;
                    t.anchor_x = ax as f32; t.anchor_y = ay as f32;
                }
            } else {
                w.attach_text(e, Text { content: str, size: size as f32, color, anchor_x: ax as f32, anchor_y: ay as f32, z, alpha: 1.0 });
            }
        });
        Ok(())
    }).unwrap());
    // ent_hide: hide both sprite and text of a slot (kept alive for reuse)
    let _ = lua.globals().set("ent_hide", lua.create_function(|_, e: u32| {
        with_world(|w| {
            if let Some(sp) = w.sprite_mut(e) { sp.w = 0.0; sp.h = 0.0; }
            if let Some(t) = w.text_mut(e) { t.content = String::new(); }
        });
        Ok(())
    }).unwrap());
    let _ = lua.globals().set("ent_has_sprite", lua.create_function(|_, e: u32| {
        Ok(with_world(|w| w.sprite(e).is_some()))
    }).unwrap());
    let _ = lua.globals().set("pointer_x", lua.create_function(|_, ()| Ok(with_world(|w| w.pointer.x as f64))).unwrap());
    let _ = lua.globals().set("pointer_y", lua.create_function(|_, ()| Ok(with_world(|w| w.pointer.y as f64))).unwrap());
    let _ = lua.globals().set("pointer_down", lua.create_function(|_, ()| Ok(with_world(|w| w.pointer.down))).unwrap());
    let _ = lua.globals().set("pointer_up", lua.create_function(|_, ()| Ok(with_world(|w| w.pointer.up))).unwrap());
    let _ = lua.globals().set("pointer_pressed", lua.create_function(|_, ()| Ok(with_world(|w| w.pointer.pressed))).unwrap());
    let _ = lua.globals().set("pointer_hit", lua.create_function(|_, ()| Ok(with_world(|w| w.pointer.hit))).unwrap());
    let _ = lua.globals().set("pointer_over", lua.create_function(|_, ()| Ok(with_world(|w| w.pointer.over))).unwrap());
    let _ = lua.globals().set("data_set", lua.create_function(|_, (k, v): (String, String)| {
        with_world(|w| w.data_set(&k, &v)); Ok(())
    }).unwrap());
    let _ = lua.globals().set("data_get", lua.create_function(|_, k: String| {
        Ok(with_world(|w| String::from(w.data_get(&k))))
    }).unwrap());
    let _ = lua.globals().set("play_sound", lua.create_function(|_, name: String| {
        unsafe { SOUNDS.push(name); }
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

// ---- JSON scene loader (option A: structured scene data + external scripts) ----
//
// Scene package shape (one JSON string passed to load_scene_json):
// {
//   "scripts": { "coin": "function update(e,dt) ... end" },   // named Lua chunks
//   "scene": {                                               // the scene document
//     "prefabs": { "Coin": { "Sprite": {...}, "Script": {"source":"coin"} } },
//     "entities": [
//       { "name": "player", "components": { "Transform": {...}, ... } },
//       { "name": "coin1", "from": "Coin", "components": { "Transform": {...} } }
//     ]
//   }
// }

use serde_json::Value as J;

fn merge_components(base: &mut serde_json::Map<String, J>, over: &serde_json::Map<String, J>) {
    for (k, v) in over {
        // deep-merge per-component: if both base and override are objects, merge their fields so an
        // override of `Transform.x` keeps `y`, etc. Otherwise the override replaces it.
        if v.is_null() {
            base.insert(k.clone(), v.clone()); // null explicitly removes the component
            continue;
        }
        match (base.get_mut(k), v) {
            (Some(J::Object(bm)), J::Object(om)) => { for (fk, fv) in om { bm.insert(fk.clone(), fv.clone()); } }
            _ => { base.insert(k.clone(), v.clone()); }
        }
    }
}

/// Resolve a prefab's full component map, following an optional `"from"` chain (nested prefabs).
/// Cycle-safe (bounded). Returns None if the prefab name is unknown.
fn resolve_prefab(prefabs: &serde_json::Map<String, J>, name: &str) -> Option<serde_json::Map<String, J>> {
    let mut chain: Vec<&str> = Vec::new();
    let mut cur = name;
    let mut guard = 0;
    loop {
        guard += 1;
        if guard > 64 { break; }
        let p = prefabs.get(cur)?.as_object()?;
        chain.push(cur);
        match p.get("from").and_then(|v| v.as_str()) {
            Some(next) if !next.is_empty() => {
                if chain.contains(&next) { break; } // cycle: stop
                cur = next;
            }
            _ => break,
        }
    }
    // apply from the root ancestor down to `name`
    let mut acc: serde_json::Map<String, J> = serde_json::Map::new();
    for n in chain.into_iter().rev() {
        if let Some(obj) = prefabs.get(n).and_then(|v| v.as_object()) {
            // ignore the `from` key itself; merge the rest
            let mut comps = obj.clone();
            comps.remove("from");
            merge_components(&mut acc, &comps);
        }
    }
    Some(acc)
}

/// Load a JSON scene package. Returns entity count, or -1 on parse error. Scripts are compiled by
/// name (`Script.source`); an unknown name leaves the entity scriptless (no error, just inert).
#[no_mangle]
pub extern "C" fn load_scene_json(p: *const u8, len: usize) -> i64 {
    let src = unsafe { core::slice::from_raw_parts(p, len) };
    let text = match core::str::from_utf8(src) { Ok(t) => t, Err(_) => return -1 };
    let root: J = match serde_json::from_str(text) { Ok(v) => v, Err(_) => return -1 };

    unsafe { OUT.clear(); }
    let mut lua = make_lua();
    let updates = lua.create_table().unwrap();

    // 1) preload named scripts into Lua globals under a private table __scripts[name] = function
    let scripts_tbl = lua.create_table().unwrap();
    if let Some(scripts) = root.get("scripts").and_then(|v| v.as_object()) {
        for (name, code) in scripts {
            if let Some(body) = code.as_str() {
                // A script file is plain Lua that defines update(e,dt). Run it, then capture the
                // `update` global into a per-script table so multiple scripts don't clobber each
                // other's globals.
                if let Ok(tbl) = lua.create_table() {
                    // run the body in a fresh env-ish way: exec, grab global update, then clear it
                    if lua.load(body).exec().is_ok() {
                        if let Ok(update) = lua.globals().get::<mlua::Function>("update") {
                            let _ = tbl.set("update", update);
                        }
                        let _ = lua.globals().set("update", mlua::Value::Nil);
                    }
                    let _ = scripts_tbl.set(name.as_str(), tbl);
                }
            }
        }
    }
    let _ = lua.globals().set("__scripts", &scripts_tbl);

    // 1b. asset manifest: id -> descriptor. Sprite.texture may be an asset id OR a raw frame name.
    //     We resolve ids to their `frame` and collect errors for unknown ids (validated below).
    let mut asset_frame: std::collections::BTreeMap<String, String> = std::collections::BTreeMap::new();
    let mut asset_meta: std::collections::BTreeMap<String, (u32, f32)> = std::collections::BTreeMap::new();
    if let Some(assets) = root.get("assets").and_then(|v| v.as_object()) {
        for (id, desc) in assets {
            if let Some(d) = desc.as_object() {
                if let Some(frame) = d.get("frame").and_then(|v| v.as_str()) {
                    asset_frame.insert(id.clone(), frame.to_string());
                }
                let frames = d.get("frames").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let fps = d.get("fps").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                asset_meta.insert(id.clone(), (frames, fps));
            }
        }
    }
    unsafe { ASSET_ERRORS.clear(); }
    let scene = match root.get("scene") { Some(s) => s, None => return -1 };
    let prefabs = scene.get("prefabs").and_then(|v| v.as_object()).cloned().unwrap_or_default();
    let entities = scene.get("entities").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    with_world(|w| { *w = World::new(); });
    // scene-level tilemaps: [{ cols, rows, tile, origin:[x,y], data:[...], solid:[...] }]
    if let Some(tms) = scene.get("tilemaps").and_then(|v| v.as_array()) {
        for t in tms {
            let o = t.as_object();
            let g = |k: &str, d: f64| o.and_then(|m| m.get(k)).and_then(|v| v.as_f64()).unwrap_or(d);
            let cols = g("cols", 0.0) as u32;
            let rows = g("rows", 0.0) as u32;
            let tile = g("tile", 32.0) as f32;
            let (ox, oy) = o.and_then(|m| m.get("origin")).and_then(|v| v.as_array())
                .map(|a| (a.get(0).and_then(|x| x.as_f64()).unwrap_or(0.0) as f32,
                          a.get(1).and_then(|x| x.as_f64()).unwrap_or(0.0) as f32)).unwrap_or((0.0, 0.0));
            let data: Vec<u32> = o.and_then(|m| m.get("data")).and_then(|v| v.as_array())
                .map(|a| a.iter().map(|x| x.as_u64().unwrap_or(0) as u32).collect()).unwrap_or_default();
            let solid: Vec<u32> = o.and_then(|m| m.get("solid")).and_then(|v| v.as_array())
                .map(|a| a.iter().map(|x| x.as_u64().unwrap_or(0) as u32).collect()).unwrap_or_default();
            if cols > 0 && rows > 0 && !data.is_empty() {
                with_world(|w| w.tilemaps.push(Tilemap { cols, rows, tile, origin: Vec2::new(ox, oy), data, solid }));
            }
        }
    }

    let mut spawned = 0i64;
    if let Some(b) = scene.get("bounds").and_then(|v| v.as_array()) {
        let bw = b.get(0).and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
        let bh = b.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
        if bw > 0.0 && bh > 0.0 { with_world(|w| w.bounds = Some((bw, bh))); }
    }
    if let Some(c) = scene.get("camera").and_then(|v| v.as_object()) {
        let cx = c.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
        let cy = c.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
        with_world(|w| w.camera = Vec2::new(cx, cy));
        if let Some(v) = c.get("view").and_then(|v| v.as_array()) {
            let vw = v.get(0).and_then(|x| x.as_f64()).unwrap_or(640.0) as f32;
            let vh = v.get(1).and_then(|x| x.as_f64()).unwrap_or(480.0) as f32;
            with_world(|w| w.view = (vw, vh));
        }
    }

    let mut pending_parents: Vec<(u32, String)> = Vec::new();
    let mut name_to_id: std::collections::BTreeMap<String, u32> = std::collections::BTreeMap::new();
    for ent in &entities {
        let name = ent.get("name").and_then(|v| v.as_str()).unwrap_or("");
        // build the component map: start from a prefab (by `from`) if present, then override
        let mut comps: serde_json::Map<String, J> = serde_json::Map::new();
        if let Some(from) = ent.get("from").and_then(|v| v.as_str()) {
            if let Some(base) = resolve_prefab(&prefabs, from) {
                comps = base;
            }
        }
        if let Some(over) = ent.get("components").and_then(|v| v.as_object()) {
            merge_components(&mut comps, over);
        }

        let e = with_world(|w| w.spawn());
        with_world(|w| w.set_name(e, name.to_string()));
        if !name.is_empty() { name_to_id.insert(name.to_string(), e); }
        if let Some(p) = ent.get("parent").and_then(|v| v.as_str()) {
            if !p.is_empty() { pending_parents.push((e, p.to_string())); }
        }

        if let Some(t) = comps.get("Transform").and_then(|v| v.as_object()) {
            let g = |k: &str| t.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
            with_world(|w| w.attach_transform(e, Transform { pos: Vec2::new(g("x"), g("y")), vel: Vec2::new(g("vx"), g("vy")) }));
        }
        if let Some(s) = comps.get("Sprite").and_then(|v| v.as_object()) {
            let raw = s.get("texture").and_then(|v| v.as_str()).unwrap_or("").to_string();
            // resolve: if `raw` is a known asset id, use its frame; else treat it as a raw frame name.
            let (texture, meta) = if let Some(frame) = asset_frame.get(&raw) {
                (frame.clone(), asset_meta.get(&raw).copied())
            } else if !raw.is_empty() && !asset_frame.is_empty() && !asset_meta.is_empty()
                && !asset_frame.values().any(|f| f == &raw) {
                // looks like an asset id (non-empty, manifest present) but isn't one, and isn't a
                // raw frame name either -> record a validation error.
                unsafe { ASSET_ERRORS.push(raw.clone()); }
                (raw.clone(), None)
            } else {
                (raw.clone(), None)
            };
            let tint = s.get("tint").and_then(|v| v.as_u64()).unwrap_or(0xffffff) as u32;
            let sw = s.get("w").and_then(|v| v.as_f64()).unwrap_or(32.0) as f32;
            let sh = s.get("h").and_then(|v| v.as_f64()).unwrap_or(32.0) as f32;
            // frames/fps default from the asset manifest, then overridden by the scene if given
            let (mframes, mfps) = meta.unwrap_or((0, 0.0));
            let frames = s.get("frames").and_then(|v| v.as_u64()).map(|v| v as u32).unwrap_or(mframes);
            let fps = s.get("fps").and_then(|v| v.as_f64()).map(|v| v as f32).unwrap_or(mfps);
            let z = s.get("z").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let alpha = s.get("alpha").and_then(|v| v.as_f64()).unwrap_or(1.0) as f32;
            let radius = s.get("radius").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
            with_world(|w| w.attach_sprite(e, Sprite { texture, tint, w: sw, h: sh, frame: 0, frames, fps, frame_time: 0.0, z, alpha, radius, rot: 0.0 }));
        }
        if let Some(tx) = comps.get("Text").and_then(|v| v.as_object()) {
            let content = tx.get("content").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let size = tx.get("size").and_then(|v| v.as_f64()).unwrap_or(14.0) as f32;
            let color = tx.get("color").and_then(|v| v.as_u64()).unwrap_or(0xffffff) as u32;
            let ax = tx.get("anchor_x").and_then(|v| v.as_f64()).unwrap_or(0.5) as f32;
            let ay = tx.get("anchor_y").and_then(|v| v.as_f64()).unwrap_or(0.5) as f32;
            let tz = tx.get("z").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            with_world(|w| w.attach_text(e, Text { content, size, color, anchor_x: ax, anchor_y: ay, z: tz, alpha: 1.0 }));
        }
        if let Some(b) = comps.get("Body").and_then(|v| v.as_object()) {
            let radius = b.get("radius").and_then(|v| v.as_f64()).unwrap_or(16.0) as f32;
            let tag = b.get("tag").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let dynamic = b.get("dynamic").and_then(|v| v.as_bool()).unwrap_or(true);
            let solid = b.get("solid").and_then(|v| v.as_bool()).unwrap_or(false);
            // optional box collider: Body { hw, hh } makes an AABB; else a circle of `radius`.
            let hw = b.get("hw").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
            let hh = b.get("hh").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
            with_world(|w| w.attach_body(e, Body { radius, tag, dynamic, solid, hw, hh }));
        }
        if let Some(sc) = comps.get("Script").and_then(|v| v.as_object()) {
            let source = sc.get("source").and_then(|v| v.as_str()).unwrap_or("");
            // bind the named script's update() to this entity
            if let Ok(script_tbl) = scripts_tbl.get::<mlua::Table>(source) {
                if let Ok(update) = script_tbl.get::<mlua::Function>("update") {
                    let _ = updates.set(e as u32, update);
                }
            }
            with_world(|w| w.attach_script(e, Script { source: source.to_string(), on_update: "update".into() }));
        }
        if comps.get("PlayerController").map(|v| !v.is_null()).unwrap_or(false) {
            with_world(|w| w.controlled = Some(e));
        }
        spawned += 1;
    }

    // second pass: resolve parent links by name
    for (child, pname) in pending_parents {
        if let Some(pid) = name_to_id.get(&pname).copied() {
            with_world(|w| w.set_parent(child, pid));
        }
    }
    // camera target by name (e.g. "camera": { "target": "player", ... })
    if let Some(tgt) = scene.get("camera").and_then(|c| c.get("target")).and_then(|v| v.as_str()) {
        if let Some(tid) = name_to_id.get(tgt).copied() {
            with_world(|w| w.camera_target = Some(tid));
        }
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
    // pointer press/release are edge events: consume them so scripts see them for exactly one tick
    with_world(|w| { w.pointer.down = false; w.pointer.up = false; });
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
    if !entity_exists(i) { return 0.0; } with_world(|w| w.world_pos(i as u32).x)
}
#[no_mangle]
pub extern "C" fn body_y(i: usize) -> f32 {
    if !entity_exists(i) { return 0.0; } with_world(|w| w.world_pos(i as u32).y)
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

/// Serialize entity `i`'s components to JSON in the shared buffer; returns byte length (0 if none).
/// This is the "click an object to see its ECS components" query. JSON is small and stable.
#[no_mangle]
pub extern "C" fn entity_json(i: usize) -> usize {
    let e = i as u32;
    let mut out = String::new();
    out.push('{');
    with_world(|w| {
        let name = w.name_of(e).unwrap_or("");
        out.push_str(&format!("\"id\":{},", e));
        out.push_str(&format!("\"name\":\"{}\",", name));
        out.push_str("\"components\":{");
        let mut first = true;
        if let Some(t) = w.transform(e) {
            out.push_str(&format!("\"Transform\":{{\"x\":{},\"y\":{},\"vx\":{},\"vy\":{}}}",
                t.pos.x, t.pos.y, t.vel.x, t.vel.y));
            first = false;
        }
        if let Some(s) = w.sprite(e) {
            if !first { out.push(','); }
            out.push_str(&format!("\"Sprite\":{{\"texture\":\"{}\",\"w\":{},\"h\":{},\"tint\":{},\"frames\":{},\"fps\":{},\"z\":{}}}",
                s.texture, s.w, s.h, s.tint, s.frames, s.fps, s.z));
            first = false;
        }
        if let Some(b) = w.body_of(e) {
            if !first { out.push(','); }
            out.push_str(&format!("\"Body\":{{\"radius\":{},\"tag\":\"{}\",\"dynamic\":{},\"solid\":{},\"hw\":{},\"hh\":{}}}",
                b.radius, b.tag, b.dynamic, b.solid, b.hw, b.hh));
            first = false;
        }
        if w.scripts.iter().any(|(id, _)| *id == e) {
            if !first { out.push(','); }
            out.push_str("\"Script\":{\"attached\":true}");
            first = false;
        }
        if w.controlled == Some(e) {
            if !first { out.push(','); }
            out.push_str("\"PlayerController\":{}");
        }
        out.push_str("}}");
    });
    unsafe {
        TEXBUF.clear();
        TEXBUF.extend_from_slice(out.as_bytes());
        TEXBUF.len()
    }
}

// ---- game-state accessors for the JS host ----
fn write_tex(s: &str) -> usize { unsafe { TEXBUF.clear(); TEXBUF.extend_from_slice(s.as_bytes()); TEXBUF.len() } }

/// Read a named game state value into the shared buffer region as an i64 (host reads via a getter).
#[no_mangle]
pub extern "C" fn state_i64(p: *const u8, len: usize) -> i64 {
    let k = match core::str::from_utf8(unsafe { core::slice::from_raw_parts(p, len) }) { Ok(s) => s, Err(_) => return 0 };
    with_world(|w| w.state_get(k))
}
#[no_mangle]
pub extern "C" fn count_tag(p: *const u8, len: usize) -> i64 {
    let t = match core::str::from_utf8(unsafe { core::slice::from_raw_parts(p, len) }) { Ok(s) => s, Err(_) => return 0 };
    with_world(|w| w.count_tag(t)) as i64
}

/// Whether entity id `i` is still alive (spawned and not despawned). Lets the host hide dead slots.
#[no_mangle]
pub extern "C" fn entity_alive(i: usize) -> u32 {
    with_world(|w| if w.alive(i as u32) { 1 } else { 0 })
}

#[cfg(test)]
mod tests {
    // Native tests for the JSON scene loader: prefab expansion, null-component removal, script
    // binding. Exercises the same code path the wasm export uses.
    use super::*;
    use std::sync::Mutex;
    // The loader uses process-global statics (single-threaded wasm assumption); serialize tests.
    static LOCK: Mutex<()> = Mutex::new(());

    fn load(json: &str) -> i64 {
        let _g = LOCK.lock().unwrap();
        load_scene_json(json.as_ptr(), json.len())
    }

    #[test]
    fn loads_entities_and_expands_prefab() {
        let json = r#"{
          "scripts": { "coin": "function update(e,dt) end" },
          "scene": {
            "prefabs": { "Coin": { "Sprite": {"texture":"coin","w":28,"h":28},
                                   "Body": {"radius":14,"tag":"coin","dynamic":false},
                                   "Script": {"source":"coin"} } },
            "entities": [
              { "name": "p", "components": { "Transform": {"x":10,"y":20},
                                             "PlayerController": {} } },
              { "name": "c1", "from": "Coin", "components": { "Transform": {"x":99,"y":88} } }
            ] } }"#;
        let n = load(json);
        assert_eq!(n, 2, "two entities spawned");
        assert_eq!(with_world(|w| w.entity_count()), 2);
        // entity 0: player, controlled
        assert_eq!(with_world(|w| w.name_of(0).map(|s| s.to_string())), Some("p".to_string()));
        assert_eq!(with_world(|w| w.controlled), Some(0));
        // entity 1: prefab Coin -> has Sprite + Body inherited, Transform overridden to 99,88
        assert_eq!(with_world(|w| w.sprite(1).map(|s| s.texture.clone())), Some("coin".to_string()));
        assert!(with_world(|w| w.body_of(1).is_some()));
        assert_eq!(with_world(|w| w.transform(1).map(|t| t.pos.x)), Some(99.0));
        assert_eq!(with_world(|w| w.transform(1).map(|t| t.pos.y)), Some(88.0));
    }

    #[test]
    fn null_component_removes_inherited() {
        // Coin has a Body; the instance sets Body: null -> the Body must not be attached.
        let json = r#"{ "scene": {
          "prefabs": { "Coin": { "Body": {"radius":14,"tag":"coin","dynamic":false} } },
          "entities": [
            { "name":"c", "from":"Coin", "components": {
                "Transform": {"x":1,"y":1}, "Body": null } } ] } }"#;
        let n = load(json);
        assert_eq!(n, 1);
        assert!(with_world(|w| w.body_of(0).is_none()), "null Body should remove it");
        assert!(with_world(|w| w.transform(0).is_some()));
    }

    #[test]
    fn script_binds_by_source_name() {
        let json = r#"{ "scripts": { "spin": "function update(e,dt) end" },
          "scene": { "entities": [
            { "name":"s", "components": { "Transform":{"x":0,"y":0}, "Script":{"source":"spin"} } } ] } }"#;
        let n = load(json);
        assert_eq!(n, 1);
        // the entity has a script hook referencing "spin"
        let hooks = with_world(|w| w.script_hooks());
        assert_eq!(hooks.len(), 1);
        assert_eq!(hooks[0].2, "update");
    }

    #[test]
    fn bad_json_returns_error() {
        assert_eq!(load("not json"), -1);
    }

    #[test]
    fn loader_sets_parent_by_name_and_world_pos() {
        let json = r#"{ "scene": { "entities": [
          { "name":"parent", "components": { "Transform": {"x":100,"y":50} } },
          { "name":"child", "parent":"parent", "components": { "Transform": {"x":10,"y":5} } } ] } }"#;
        let n = load(json);
        assert_eq!(n, 2);
        // child is entity 1; its world pos = 110,55
        let p = with_world(|w| w.world_pos(1));
        assert_eq!((p.x, p.y), (110.0, 55.0));
        assert_eq!(with_world(|w| w.parent_of(1)), Some(0));
    }

    #[test]
    fn nested_prefab_chain_and_deep_override() {
        // Base -> Mid (adds Body, overrides Sprite.texture) -> entity from Mid (overrides Transform.x)
        let json = r#"{ "scene": {
          "prefabs": {
            "Base": { "Transform": {"x":1,"y":2}, "Sprite": {"texture":"a","w":10,"h":10} },
            "Mid":  { "from":"Base", "Sprite": {"texture":"b"}, "Body": {"radius":5,"tag":"m","dynamic":false} }
          },
          "entities": [
            { "name":"e", "from":"Mid", "components": { "Transform": {"x":99} } } ] } }"#;
        let n = load(json);
        assert_eq!(n, 1);
        // Sprite came from Mid (texture b), size kept from Base (w/h 10) via deep merge
        assert_eq!(with_world(|w| w.sprite(0).map(|s| s.texture.clone())), Some("b".to_string()));
        assert_eq!(with_world(|w| w.sprite(0).map(|s| s.w)), Some(10.0));
        // Body from Mid present
        assert!(with_world(|w| w.body_of(0).is_some()));
        // Transform: x overridden to 99, y kept from Base (2)
        assert_eq!(with_world(|w| w.transform(0).map(|t| (t.pos.x, t.pos.y))), Some((99.0, 2.0)));
    }

    #[test]
    fn prefab_cycle_is_safe() {
        let json = r#"{ "scene": {
          "prefabs": { "A": {"from":"B","Transform":{"x":1,"y":1}}, "B":{"from":"A","Transform":{"x":2,"y":2}} },
          "entities": [ { "name":"e","from":"A" } ] } }"#;
        let n = load(json); // must not hang; returns 1
        assert_eq!(n, 1);
    }

    #[test]
    fn loader_camera_follows_target() {
        let json = r#"{ "scene": {
          "bounds": [1400, 480], "camera": {"target":"p","view":[640,480]},
          "entities": [ { "name":"p", "components": { "Transform": {"x":900,"y":240} } } ] } }"#;
        let n = load(json);
        assert_eq!(n, 1);
        with_world(|w| w.step(1.0/60.0));
        let cx = with_world(|w| w.camera.x);
        assert!((cx - 580.0).abs() < 0.01, "camera x {}", cx);
    }

    #[test]
    fn asset_id_resolves_to_frame() {
        let json = r#"{ "assets": { "a_coin": {"type":"sprite","frame":"coin"},
                                     "a_hero": {"type":"sprite","frame":"hero"} },
          "scene": { "entities": [
            { "name":"c", "components": { "Transform":{"x":0,"y":0}, "Sprite":{"texture":"a_coin"} } },
            { "name":"h", "components": { "Transform":{"x":0,"y":0}, "Sprite":{"texture":"a_hero"} } } ] } }"#;
        let n = load(json);
        assert_eq!(n, 2);
        assert_eq!(with_world(|w| w.sprite(0).map(|s| s.texture.clone())), Some("coin".to_string()));
        assert_eq!(with_world(|w| w.sprite(1).map(|s| s.texture.clone())), Some("hero".to_string()));
        assert_eq!(asset_errors(), 0, "all asset ids resolved");
    }

    #[test]
    fn missing_asset_is_reported() {
        let json = r#"{ "assets": { "a_coin": {"type":"sprite","frame":"coin"} },
          "scene": { "entities": [
            { "name":"c", "components": { "Transform":{"x":0,"y":0}, "Sprite":{"texture":"a_nope"} } } ] } }"#;
        let n = load(json);
        assert_eq!(n, 1);
        assert_eq!(asset_errors(), 1, "unknown asset id reported");
        let k = asset_error_name(0);
        let got = unsafe { core::str::from_utf8(core::slice::from_raw_parts(tex_ptr(), k)).unwrap().to_string() };
        assert_eq!(got, "a_nope");
    }
}

/// Current animation frame index of entity i's sprite (0 if none).
#[no_mangle]
pub extern "C" fn body_frame(i: usize) -> u32 {
    with_world(|w| w.sprite(i as u32).map(|s| s.frame)).unwrap_or(0)
}
/// Camera scroll offset (x) the renderer should subtract.
#[no_mangle]
pub extern "C" fn camera_x() -> f32 { with_world(|w| w.camera.x) }
#[no_mangle]
pub extern "C" fn camera_y() -> f32 { with_world(|w| w.camera.y) }

/// Box half-extents of entity i's collider (0,0 if it's a circle). For debug drawing / editor.
#[no_mangle]
pub extern "C" fn body_hw(i: usize) -> f32 { with_world(|w| w.body_of(i as u32).map(|b| b.hw)).unwrap_or(0.0) }
#[no_mangle]
pub extern "C" fn body_hh(i: usize) -> f32 { with_world(|w| w.body_of(i as u32).map(|b| b.hh)).unwrap_or(0.0) }

/// Draw order (sprite z) of entity i.
#[no_mangle]
pub extern "C" fn body_z(i: usize) -> i32 { with_world(|w| w.sprite(i as u32).map(|s| s.z)).unwrap_or(0) }

/// Number of sound events queued since the last drain (host plays then calls clear_sounds).
#[no_mangle]
pub extern "C" fn sound_count() -> usize { unsafe { SOUNDS.len() } }
/// Copy sound event i's name into the shared buffer; returns length (read bytes via tex_ptr).
#[no_mangle]
pub extern "C" fn sound_name(i: usize) -> usize {
    let s = unsafe { SOUNDS.get(i).cloned() }.unwrap_or_default();
    unsafe { TEXBUF.clear(); TEXBUF.extend_from_slice(s.as_bytes()); TEXBUF.len() }
}
/// Clear the sound queue (host calls after playing this frame's events).
#[no_mangle]
pub extern "C" fn clear_sounds() { unsafe { SOUNDS.clear(); } }

/// Number of missing-asset references found during the last load (0 = all resolved).
#[no_mangle]
pub extern "C" fn asset_errors() -> usize { unsafe { ASSET_ERRORS.len() } }
/// Copy missing-asset reference i into the shared buffer; returns length (read via tex_ptr).
#[no_mangle]
pub extern "C" fn asset_error_name(i: usize) -> usize {
    let s = unsafe { ASSET_ERRORS.get(i).cloned() }.unwrap_or_default();
    unsafe { TEXBUF.clear(); TEXBUF.extend_from_slice(s.as_bytes()); TEXBUF.len() }
}

// ---- tilemap accessors for the renderer ----
#[no_mangle]
pub extern "C" fn tilemap_count() -> usize { with_world(|w| w.tilemaps.len()) }
fn tm<R>(i: usize, f: impl FnOnce(&Tilemap) -> R) -> Option<R> {
    with_world(|w| w.tilemaps.get(i).map(f))
}
#[no_mangle]
pub extern "C" fn tilemap_cols(i: usize) -> u32 { tm(i, |t| t.cols).unwrap_or(0) }
#[no_mangle]
pub extern "C" fn tilemap_rows(i: usize) -> u32 { tm(i, |t| t.rows).unwrap_or(0) }
#[no_mangle]
pub extern "C" fn tilemap_tile(i: usize) -> f32 { tm(i, |t| t.tile).unwrap_or(0.0) }
#[no_mangle]
pub extern "C" fn tilemap_origin_x(i: usize) -> f32 { tm(i, |t| t.origin.x).unwrap_or(0.0) }
#[no_mangle]
pub extern "C" fn tilemap_origin_y(i: usize) -> f32 { tm(i, |t| t.origin.y).unwrap_or(0.0) }
#[no_mangle]
pub extern "C" fn tilemap_at(i: usize, cx: u32, cy: u32) -> u32 { tm(i, |t| t.tile_at(cx, cy)).unwrap_or(0) }

// ---- pointer input from JS + text accessors for the renderer ----
/// JS pushes pointer state each frame. Host computes `hit`/`over` (or we do it here via hit_test).
#[no_mangle]
pub extern "C" fn set_pointer(x: f32, y: f32, down: bool, up: bool, pressed: bool) {
    with_world(|w| {
        // x/y always update (needed for drag). down/up are one-shot edges the engine consumes in tick().
        w.pointer.x = x; w.pointer.y = y; w.pointer.pressed = pressed;
        if down { w.pointer.down = true; }
        if up { w.pointer.up = true; }
        let hit = w.hit_test(x, y).unwrap_or(u32::MAX);
        w.pointer.over = hit;
        if down { w.pointer.hit = hit; }
    });
}
/// Drag helpers for JS: current pointer still-pressed state, and the entity hit at press.
#[no_mangle]
pub extern "C" fn pointer_pressed() -> u32 { with_world(|w| if w.pointer.pressed { 1 } else { 0 }) }
/// Copy entity i's text content into the shared buffer; returns length (0 = no text).
#[no_mangle]
pub extern "C" fn text_of(i: usize) -> usize {
    let s = with_world(|w| w.text(i as u32).map(|t| t.content.clone())).unwrap_or_default();
    unsafe { TEXBUF.clear(); TEXBUF.extend_from_slice(s.as_bytes()); TEXBUF.len() }
}
#[no_mangle]
pub extern "C" fn text_z(i: usize) -> i32 { with_world(|w| w.text(i as u32).map(|t| t.z)).unwrap_or(0) }
#[no_mangle]
pub extern "C" fn text_size(i: usize) -> f32 { with_world(|w| w.text(i as u32).map(|t| t.size)).unwrap_or(12.0) }
#[no_mangle]
pub extern "C" fn text_color(i: usize) -> u32 { with_world(|w| w.text(i as u32).map(|t| t.color)).unwrap_or(0xffffff) }
#[no_mangle]
pub extern "C" fn text_anchor_x(i: usize) -> f32 { with_world(|w| w.text(i as u32).map(|t| t.anchor_x)).unwrap_or(0.5) }
#[no_mangle]
pub extern "C" fn text_anchor_y(i: usize) -> f32 { with_world(|w| w.text(i as u32).map(|t| t.anchor_y)).unwrap_or(0.5) }
/// Number of entities that have any visible thing (count is entity_count); used to know when a Text exists.
#[no_mangle]
pub extern "C" fn has_text(i: usize) -> u32 { with_world(|w| if w.text(i as u32).is_some() { 1 } else { 0 }) }

#[no_mangle]
pub extern "C" fn pointer_hit_id() -> u32 { with_world(|w| w.pointer.hit) }
#[no_mangle]
pub extern "C" fn hit_test_id(x: f32, y: f32) -> i32 { with_world(|w| w.hit_test(x,y).map(|e| e as i32).unwrap_or(-1)) }

#[no_mangle]
pub extern "C" fn has_sprite(i: usize) -> u32 { with_world(|w| if w.sprite(i as u32).is_some() { 1 } else { 0 }) }

// ---- structured (JSON) state bridge for the network layer ----
/// JS (network client) pushes authoritative JSON for a key, e.g. set_data("board", "[...]").
#[no_mangle]
pub extern "C" fn set_data(kp: *const u8, kl: usize, vp: *const u8, vl: usize) {
    let k = core::str::from_utf8(unsafe { core::slice::from_raw_parts(kp, kl) }).unwrap_or("");
    let v = core::str::from_utf8(unsafe { core::slice::from_raw_parts(vp, vl) }).unwrap_or("");
    with_world(|w| w.data_set(k, v));
}
/// Copy structured state for `key` into the shared buffer; returns length (read via tex_ptr).
#[no_mangle]
pub extern "C" fn read_data(kp: *const u8, kl: usize) -> usize {
    let k = core::str::from_utf8(unsafe { core::slice::from_raw_parts(kp, kl) }).unwrap_or("");
    let val = with_world(|w| String::from(w.data_get(k)));
    unsafe { TEXBUF.clear(); TEXBUF.extend_from_slice(val.as_bytes()); TEXBUF.len() }
}

#[no_mangle]
pub extern "C" fn body_alpha(i: usize) -> f32 { with_world(|w| w.sprite(i as u32).map(|s| s.alpha)).unwrap_or(1.0) }
#[no_mangle]
pub extern "C" fn body_radius(i: usize) -> f32 { with_world(|w| w.sprite(i as u32).map(|s| s.radius)).unwrap_or(0.0) }
#[no_mangle]
pub extern "C" fn text_alpha(i: usize) -> f32 { with_world(|w| w.text(i as u32).map(|t| t.alpha)).unwrap_or(1.0) }

#[no_mangle]
pub extern "C" fn body_rot(i: usize) -> f32 { with_world(|w| w.sprite(i as u32).map(|s| s.rot)).unwrap_or(0.0) }
