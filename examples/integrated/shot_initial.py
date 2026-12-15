#!/usr/bin/env python3
import json, time, base64, urllib.request
BASE="http://127.0.0.1:4444"; URL="https://8080--pixi-2d.sandbox.10.199.64.20.nip.io/"
def post(p,b,t=40):
    r=urllib.request.Request(BASE+p,data=json.dumps(b).encode(),headers={"Content-Type":"application/json"})
    with urllib.request.urlopen(r,timeout=t) as x: return json.load(x)["value"]
caps={"capabilities":{"alwaysMatch":{"browserName":"chrome","acceptInsecureCerts":True,
 "goog:chromeOptions":{"args":["--ignore-certificate-errors","--no-sandbox","--enable-unsafe-swiftshader"]}}}}
sid=post("/session",caps)["sessionId"]
try:
    post("/session/"+sid+"/url",{"url":URL},t=25); time.sleep(4)
    post("/session/"+sid+"/timeouts",{"script":8000},t=8)
    st=post("/session/"+sid+"/execute/sync",{"script":"return JSON.stringify({load:window.__lastLoad,atlas:(window.__editor||{}).atlasFrames})","args":[]},t=12)
    print("state:",st)
    with urllib.request.urlopen(BASE+"/session/"+sid+"/screenshot",timeout=30) as r:
        open("/tmp/initial.png","wb").write(base64.b64decode(json.load(r)["value"]))
finally:
    try: urllib.request.urlopen(urllib.request.Request(BASE+"/session/"+sid,method="DELETE"),timeout=15)
    except: pass
