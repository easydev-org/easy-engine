#!/usr/bin/env python3
"""Verify live scene editing: load the editor, confirm initial scene, then replace the textarea with
a 5-entity scene, click Reload, and confirm the world now has 5 entities (hot reload works)."""
import json, time, base64, urllib.request, sys

BASE = "http://127.0.0.1:4444"
URL = "https://8080--pixi-2d.sandbox.10.199.64.20.nip.io/"

def post(path, body, t=40):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=t) as r:
        return json.load(r)["value"]

caps = {"capabilities": {"alwaysMatch": {"browserName": "chrome", "acceptInsecureCerts": True,
    "goog:chromeOptions": {"args": ["--ignore-certificate-errors", "--no-sandbox", "--enable-unsafe-swiftshader"]}}}}
sid = post("/session", caps)["sessionId"]
print("session:", sid)
try:
    post("/session/" + sid + "/url", {"url": URL}, t=25)
    time.sleep(3)
    post("/session/" + sid + "/timeouts", {"script": 8000}, t=8)

    initial = post("/session/" + sid + "/execute/sync",
                   {"script": "return JSON.stringify(window.__lastLoad||{})", "args": []}, t=12)
    print("initial:", initial)

    # a new scene with 5 entities (2 prefab coins + player + 2 extra)
    new_scene = '''
prefab("Coin", { Sprite = { tint = 16740419, w = 32, h = 32 }, Script = { update = [[ if get_vx(e) == 0 then set_vx(e, 40) end ]] } })
scene("edited", function()
  entity("player", { Transform = { x = 50, y = 100, vx = 50 }, Sprite = { tint = 16734815, w = 36, h = 36 }, Script = { update = [[ set_vx(e, get_vx(e) + dt * 20) ]] } })
  entity("a", { from = "Coin", Transform = { x = 200, y = 100 } })
  entity("b", { from = "Coin", Transform = { x = 300, y = 100 } })
  entity("c", { from = "Coin", Transform = { x = 400, y = 100 } })
  entity("d", { from = "Coin", Transform = { x = 500, y = 100 } })
end)
''' + "\n"
    # set textarea + click reload
    res = post("/session/" + sid + "/execute/sync", {"script": """
        const ta = document.getElementById('src');
        ta.value = arguments[0];
        document.getElementById('reload').click();
        return JSON.stringify(window.__lastLoad||{});
    """, "args": [new_scene]}, t=12)
    print("after reload:", res)
    time.sleep(1)
    stat = post("/session/" + sid + "/execute/sync",
                {"script": "return document.getElementById('stat').textContent", "args": []}, t=12)
    print("hud:", stat)

    b64 = post("/session/" + sid + "/screenshot", {}) if False else None
    # screenshot
    import urllib.request as u
    with u.urlopen(BASE + "/session/" + sid + "/screenshot", timeout=30) as r:
        b64 = json.load(r)["value"]
    open("/tmp/editor.png", "wb").write(base64.b64decode(b64))

    loaded = json.loads(res)
    ok = loaded.get("ok") and loaded.get("count") == 5
    print("PASS: live reload changed the world to 5 entities" if ok else "FAIL")
    sys.exit(0 if ok else 1)
finally:
    try: urllib.request.urlopen(urllib.request.Request(BASE + "/session/" + sid, method="DELETE"), timeout=20)
    except Exception: pass
