#!/usr/bin/env python3
import json,time,base64,urllib.request
B="http://127.0.0.1:4444";U="https://8080--pixi-2d.sandbox.10.199.64.20.nip.io/"
def p(x,b,t=40):
    r=urllib.request.Request(B+x,data=json.dumps(b).encode(),headers={"Content-Type":"application/json"})
    with urllib.request.urlopen(r,timeout=t) as z: return json.load(z)["value"]
c={"capabilities":{"alwaysMatch":{"browserName":"chrome","acceptInsecureCerts":True,"goog:chromeOptions":{"args":["--ignore-certificate-errors","--no-sandbox","--enable-unsafe-swiftshader"]}}}}
s=p("/session",c)["sessionId"]
try:
    p("/session/"+s+"/url",{"url":U},t=25); time.sleep(5)
    p("/session/"+s+"/timeouts",{"script":8000},t=8)
    # select the player (entity 0) via a synthetic click at its position
    p("/session/"+s+"/execute/sync",{"script":"""
        const ex=window.__ex; const rect=document.querySelector('canvas').getBoundingClientRect();
        const cx=rect.left+ex.body_x(0)*(rect.width/640), cy=rect.top+ex.body_y(0)*(rect.height/480);
        document.querySelector('canvas').dispatchEvent(new MouseEvent('click',{clientX:cx,clientY:cy,bubbles:true}));
        return 1;""","args":[]},t=12)
    time.sleep(0.4)
    with urllib.request.urlopen(B+"/session/"+s+"/screenshot",timeout=30) as r:
        open("/tmp/inspect.png","wb").write(base64.b64decode(json.load(r)["value"]))
finally:
    try: urllib.request.urlopen(urllib.request.Request(B+"/session/"+s,method="DELETE"),timeout=15)
    except: pass
