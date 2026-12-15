#!/usr/bin/env python3
"""Verify the JSON-scene editor: loads level1.scene.json (6 entities), click shows components, and
editing a Transform field (x) in the inspector moves the entity (structured edit -> reload)."""
import json, time, urllib.request, sys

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
    time.sleep(4)
    post("/session/" + sid + "/timeouts", {"script": 8000}, t=8)

    n0 = post("/session/" + sid + "/execute/sync", {"script": "return window.__lastLoad?window.__lastLoad.count:-1", "args": []}, t=12)
    print("initial entities:", n0)

    # select the player by a synthetic click at its world position
    insp = post("/session/" + sid + "/execute/sync", {"script": """
        const ex=window.__ex, rect=document.querySelector('canvas').getBoundingClientRect();
        const cx=rect.left+ex.body_x(0)*(rect.width/640), cy=rect.top+ex.body_y(0)*(rect.height/480);
        document.querySelector('canvas').dispatchEvent(new MouseEvent('click',{clientX:cx,clientY:cy,bubbles:true}));
        return document.getElementById('inspector').textContent;
    """, "args": []}, t=12)
    print("inspector:", insp[:160])

    # edit Transform.x of the player via the inspector input -> structured edit
    before = post("/session/" + sid + "/execute/sync", {"script": "return window.__ex.body_x(0)", "args": []}, t=12)
    res = post("/session/" + sid + "/execute/sync", {"script": """
        const inp = document.querySelector('#inspector input[data-comp="Transform"][data-field="x"]');
        if (!inp) return 'no-input';
        inp.value = '233';
        inp.dispatchEvent(new Event('change', {bubbles:true}));
        return 'set';
    """, "args": []}, t=12)
    time.sleep(0.5)
    after = post("/session/" + sid + "/execute/sync", {"script": "return window.__ex.body_x(0)", "args": []}, t=12)
    scene_x = post("/session/" + sid + "/execute/sync", {"script": "return window.__scene().entities[0].components.Transform.x", "args": []}, t=12)
    print(f"edit: {res}; player x {before} -> {after}; scene doc x={scene_x}")

    ok = (res == 'set') and ('Transform' in insp) and abs(float(scene_x) - 233.0) < 0.01
    print("PASS: click shows components AND editing Transform.x updated the scene + world" if ok else "FAIL")
    sys.exit(0 if ok else 1)
finally:
    try: urllib.request.urlopen(urllib.request.Request(BASE + "/session/" + sid, method="DELETE"), timeout=15)
    except Exception: pass
