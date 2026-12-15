#!/usr/bin/env python3
"""Collaboration test: two independent browser sessions on the same doc.
Session A loads the editor, edits the scene to N entities and saves.
Session B (already open) must receive the change over SSE and update its world."""
import json, time, urllib.request, urllib.parse, sys

BASE = "http://127.0.0.1:4444"
PAGE = "https://8080--pixi-2d.sandbox.10.199.64.20.nip.io/"

def post(path, body, t=40):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=t) as r:
        return json.load(r)["value"]

def new_session():
    caps = {"capabilities": {"alwaysMatch": {"browserName": "chrome", "acceptInsecureCerts": True,
        "goog:chromeOptions": {"args": ["--ignore-certificate-errors", "--no-sandbox", "--enable-unsafe-swiftshader"]}}}}
    return post("/session", caps)["sessionId"]

sidA = new_session(); sidB = new_session()
print("A =", sidA, "B =", sidB)
try:
    for sid in (sidA, sidB):
        post("/session/" + sid + "/url", {"url": PAGE}, t=25)
    time.sleep(4)
    for sid in (sidA, sidB):
        post("/session/" + sid + "/timeouts", {"script": 8000}, t=8)

    a0 = post("/session/" + sidA + "/execute/sync", {"script": "return JSON.stringify(window.__lastLoad||{})", "args": []}, t=12)
    b0 = post("/session/" + sidB + "/execute/sync", {"script": "return JSON.stringify(window.__lastLoad||{})", "args": []}, t=12)
    print("A initial:", a0, " B initial:", b0)

    # A edits to a 7-entity scene and saves
    scene7 = '''
prefab("Coin", { Sprite = { texture = "coin", w = 32, h = 32 }, Script = { update = [[ if get_vx(e) == 0 then set_vx(e, 30) end ]] } })
scene("collab", function()
  entity("p", { Transform = { x = 60, y = 80, vx = 40 }, Sprite = { texture = "hero", w = 36, h = 36 }, Script = { update = [[ set_vx(e, get_vx(e) + dt*10) ]] } })
''' + "\n".join([f'  entity("c{i}", {{ from = "Coin", Transform = {{ x = {150+i*60}, y = 200 }} }})' for i in range(6)]) + '''
end)
'''
    post("/session/" + sidA + "/execute/sync", {"script": """
        document.getElementById('src').value = arguments[0];
        document.getElementById('reload').click();
        return 'ok';
    """, "args": [scene7]}, t=12)
    print("A saved 7-entity scene")

    # give SSE a moment, then check B
    changed = False
    for i in range(10):
        time.sleep(1)
        b = post("/session/" + sidB + "/execute/sync",
                 {"script": "return JSON.stringify({load:window.__lastLoad, ver:window.__doc&&window.__doc.version, txt:document.getElementById('src').value.length})", "args": []}, t=12)
        print("B poll", i, b)
        j = json.loads(b)
        if j.get("load", {}).get("count") == 7:
            changed = True
            break

    print("PASS: B received A's edit over SSE and reloaded to 7 entities" if changed else "FAIL: B did not sync")
    sys.exit(0 if changed else 1)
finally:
    for sid in (sidA, sidB):
        try: urllib.request.urlopen(urllib.request.Request(BASE + "/session/" + sid, method="DELETE"), timeout=15)
        except Exception: pass
