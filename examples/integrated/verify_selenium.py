#!/usr/bin/env python3
"""Load the integrated demo (Rust core + Lua + PixiJS) in headless Chrome, wait, read
window.__engine, and screenshot."""
import json, base64, time, urllib.request, sys

BASE = "http://127.0.0.1:4444"
URL  = "https://8080--pixi-2d.sandbox.10.199.64.20.nip.io/"

def post(path, body):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)["value"]

def get(path):
    with urllib.request.urlopen(BASE + path, timeout=60) as r:
        return json.load(r)["value"]

caps = {"capabilities": {"alwaysMatch": {
    "browserName": "chrome",
    "acceptInsecureCerts": True,
    "goog:chromeOptions": {"args": ["--ignore-certificate-errors", "--no-sandbox", "--enable-unsafe-swiftshader"]},
}}}
sess = post("/session", caps)
sid = sess["sessionId"]
print("session:", sid)
try:
    post(f"/session/{sid}/url", {"url": URL})
    time.sleep(4)
    state = post(f"/session/{sid}/execute/sync", {"script": """
        const e = window.__engine;
        if (!e) return { ready:false, reason:'no __engine' };
        if (e.ready === false) return { ready:false, error:e.error };
        const c = document.querySelector('canvas');
        return { ready:e.ready, scriptOk:e.scriptOk, count:e.count, wasm:e.wasm,
                 hasCanvas: !!c, canvasW:(c||{}).width };
    """, "args": []})
    print("state:", json.dumps(state))
    b64 = get(f"/session/{sid}/screenshot")
    open("/tmp/integrated.png","wb").write(base64.b64decode(b64))
    ok = state.get("ready") and state.get("scriptOk") and state.get("hasCanvas")
    print("PASS: Rust core + Lua script + PixiJS all live in the browser" if ok else "FAIL")
    sys.exit(0 if ok else 1)
finally:
    try: urllib.request.urlopen(urllib.request.Request(BASE + f"/session/{sid}", method="DELETE"), timeout=30)
    except Exception: pass
