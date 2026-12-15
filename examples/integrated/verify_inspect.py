#!/usr/bin/env python3
"""Verify: (a) clicking an object shows its ECS components in the inspector, (b) the +Coin button
creates a new entity (count increases) via the scene text."""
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
    time.sleep(5)
    post("/session/" + sid + "/timeouts", {"script": 8000}, t=8)

    n0 = post("/session/" + sid + "/execute/sync",
              {"script": "return window.__lastLoad ? window.__lastLoad.count : -1", "args": []}, t=12)
    print("initial entities:", n0)

    # (a) select entity 0 programmatically (same path as a click) and read the inspector
    insp = post("/session/" + sid + "/execute/sync", {"script": """
        // hit-test the player at its world position by synthesising a click there
        const ex = window.__ex;
        const px = ex.body_x(0), py = ex.body_y(0);
        const rect = document.querySelector('canvas').getBoundingClientRect();
        const W = 640, H = 480;
        const cx = rect.left + px * (rect.width / W);
        const cy = rect.top + py * (rect.height / H);
        document.querySelector('canvas').dispatchEvent(new MouseEvent('click', {clientX: cx, clientY: cy, bubbles: true}));
        return document.getElementById('inspector').textContent;
    """, "args": []}, t=12)
    print("inspector after click:", insp[:200])

    # (b) click +Coin button
    post("/session/" + sid + "/execute/sync", {"script": """
        document.querySelector('[data-new=coin]').click();
        return 1;
    """, "args": []}, t=12)
    time.sleep(2)
    n1 = post("/session/" + sid + "/execute/sync",
              {"script": "return window.__lastLoad ? window.__lastLoad.count : -1", "args": []}, t=12)
    print("entities after +Coin:", n1)

    got_comps = ("Transform" in insp and "Sprite" in insp)
    created = isinstance(n1, int) and isinstance(n0, int) and n1 == n0 + 1
    print("PASS: click shows components AND +Coin created an entity" if (got_comps and created)
          else f"FAIL (comps={got_comps}, created={created})")
    sys.exit(0 if (got_comps and created) else 1)
finally:
    try: urllib.request.urlopen(urllib.request.Request(BASE + "/session/" + sid, method="DELETE"), timeout=15)
    except Exception: pass
