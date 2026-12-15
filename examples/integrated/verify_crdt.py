#!/usr/bin/env python3
"""CRDT concurrency test: two editors on the same Y.Text. A appends a comment line; B appends a
different comment line. Both must converge to a text containing BOTH lines (real concurrent merge,
not last-write-wins which would drop one)."""
import json, time, urllib.request, sys

BASE = "http://127.0.0.1:4444"
URL = "https://8080--pixi-2d.sandbox.10.199.64.20.nip.io/"

def post(path, body, t=40):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=t) as r:
        return json.load(r)["value"]

def new_session():
    caps = {"capabilities": {"alwaysMatch": {"browserName": "chrome", "acceptInsecureCerts": True,
        "goog:chromeOptions": {"args": ["--ignore-certificate-errors", "--no-sandbox", "--enable-unsafe-swiftshader"]}}}}
    return post("/session", caps)["sessionId"]

sa = new_session(); sb = new_session()
print("A", sa, "B", sb)
try:
    for s in (sa, sb):
        post("/session/" + s + "/url", {"url": URL}, t=25)
    time.sleep(5)  # let WS connect + seed
    def ws_open(s):
        return post("/session/" + s + "/execute/sync", {"script": "return !!window.__wsOpen", "args": []}, t=12)
    print("A wsOpen:", ws_open(sa), "B wsOpen:", ws_open(sb))

    # A appends a line; B appends a different line (concurrently)
    post("/session/" + sa + "/execute/sync", {"script": """
        const t = window.__ydoc ? null : null;
        // append via the exposed Y api: we exposed __appendA helper? use textarea input path instead.
        const ta = document.getElementById('src');
        ta.value = ta.value + '\\n-- edit-from-A\\n';
        ta.dispatchEvent(new Event('input'));
        return ta.value.length;
    """, "args": []}, t=12)
    post("/session/" + sb + "/execute/sync", {"script": """
        const ta = document.getElementById('src');
        ta.value = ta.value + '\\n-- edit-from-B\\n';
        ta.dispatchEvent(new Event('input'));
        return ta.value.length;
    """, "args": []}, t=12)

    # wait for sync, then read both texts
    time.sleep(3)
    def text(s):
        return post("/session/" + s + "/execute/sync",
                    {"script": "return document.getElementById('src').value", "args": []}, t=12)
    ta = text(sa); tb = text(sb)
    hasA = 'edit-from-A' in ta and 'edit-from-A' in tb
    hasB = 'edit-from-B' in ta and 'edit-from-B' in tb
    same = ta == tb
    print(f"A has A&B: {hasA}/{hasB}, B has A&B: {'edit-from-A' in tb}/{'edit-from-B' in tb}, converged: {same}")
    ok = hasA and hasB and same
    print("PASS: concurrent edits merged (CRDT), both peers converged" if ok else "FAIL: did not merge")
    sys.exit(0 if ok else 1)
finally:
    for s in (sa, sb):
        try: urllib.request.urlopen(urllib.request.Request(BASE + "/session/" + s, method="DELETE"), timeout=15)
        except Exception: pass
