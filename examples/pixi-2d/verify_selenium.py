#!/usr/bin/env python3
"""Drive selenium-standalone-chrome via the W3C WebDriver HTTP API to load the pixi-2d demo,
let it run a second, read the Rust-driven tick counter, dump console errors, and screenshot."""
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

# 1. create a session (ignore cert errors for our self-signed dev TLS)
caps = {"capabilities": {"alwaysMatch": {
    "browserName": "chrome",
    "acceptInsecureCerts": True,
    "goog:chromeOptions": {"args": ["--ignore-certificate-errors", "--no-sandbox"]},
}}}
sess = post("/session", caps)
sid = sess["sessionId"]
print("session:", sid)

try:
    post(f"/session/{sid}/url", {"url": URL})
    time.sleep(3)  # let wasm + pixi boot and the RAF loop tick

    # 2. read the Rust-driven state exposed as window.__engine
    state = post(f"/session/{sid}/execute/sync", {"script": """
        const e = window.__engine;
        if (!e) return { ready:false, reason:'window.__engine missing' };
        if (e.ready === false) return { ready:false, error:e.error };
        return { ready:true, tick:e.game.tick, drawn:e.game.drawn,
                 hasCanvas: !!document.querySelector('canvas'),
                 canvasW: (document.querySelector('canvas')||{}).width };
    """, "args": []})
    print("state:", json.dumps(state))

    # 3. screenshot
    b64 = get(f"/session/{sid}/screenshot")
    png = base64.b64decode(b64)
    open("/tmp/pixi-shot.png", "wb").write(png)
    print("screenshot bytes:", len(png))

    ok = state.get("ready") and state.get("tick", 0) > 0 and state.get("drawn", 0) > 0 and state.get("hasCanvas")
    print("PASS: Rust core ticked and PixiJS drew" if ok else "FAIL")
    sys.exit(0 if ok else 1)
finally:
    try: urllib.request.urlopen(urllib.request.Request(BASE + f"/session/{sid}", method="DELETE"), timeout=30)
    except Exception: pass
