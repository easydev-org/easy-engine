use mlua::Lua;
use std::sync::{Arc, Mutex};

static mut OUT: Vec<u8> = Vec::new();

#[no_mangle]
pub extern "C" fn run_script(p: *const u8, len: usize) -> i64 {
    let src = unsafe { core::slice::from_raw_parts(p, len) };
    let code = core::str::from_utf8(src).unwrap_or("");
    let lua = Lua::new();
    let log = Arc::new(Mutex::new(Vec::<u8>::new()));
    let log2 = log.clone();
    let print = lua.create_function(move |_, s: mlua::String| {
        log2.lock().unwrap().extend_from_slice(&s.as_bytes());
        log2.lock().unwrap().push(10u8);
        Ok(())
    });
    match print {
        Ok(f) => { let _ = lua.globals().set("print", f); }
        Err(_) => {}
    }
    let r = lua.load(code).eval::<i64>().unwrap_or(-999);
    unsafe { OUT = log.lock().unwrap().clone(); }
    r
}

#[no_mangle]
pub extern "C" fn out_ptr() -> *const u8 { unsafe { OUT.as_ptr() } }
#[no_mangle]
pub extern "C" fn out_len() -> usize { unsafe { OUT.len() } }
