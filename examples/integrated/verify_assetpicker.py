#!/usr/bin/env python3
"""Verify the asset picker: editor loads manifest, selecting the player shows a texture <select> of
asset ids, changing it updates the scene document."""
import json, time, urllib.request, sys
BASE="http://127.0.0.1:4444"; URL="https://8080--pixi-2d.sandbox.10.199.64.20.nip.io/examples/integrated/index.html"
def post(p,b,t=40):
    r=urllib.request.Request(BASE+p,data=json.dumps(b).encode(),headers={"Content-Type":"application/json"})
    return json.load(urllib.request.urlopen(r,timeout=t))["value"]
c={"capabilities":{"alwaysMatch":{"browserName":"chrome","acceptInsecureCerts":True,"goog:chromeOptions":{"args":["--ignore-certificate-errors","--no-sandbox","--enable-unsafe-swiftshader"]}}}}
s=post("/session",c)["sessionId"]
def ev(js,t=12): return post("/session/"+s+"/execute/sync",{"script":js,"args":[]},t=t)
try:
    post("/session/"+s+"/url",{"url":URL},t=25)
    post("/session/"+s+"/timeouts",{"script":8000},t=8)
    for _ in range(30):
        time.sleep(0.3)
        try:
            if ev("return !!(window.__lastLoad)"): break
        except Exception: pass
    # select the player (entity 0) by clicking its world pos
    ev("""(()=>{const ex=window.__ex,r=document.querySelector('canvas').getBoundingClientRect();
      document.querySelector('canvas').dispatchEvent(new MouseEvent('click',{clientX:r.left+ex.body_x(0)*(r.width/640),clientY:r.top+ex.body_y(0)*(r.height/480),bubbles:true}));})()""")
    time.sleep(0.3)
    has_sel = ev("return !!document.querySelector('#inspector select[data-asset]')")
    opts = ev("return Array.from(document.querySelectorAll('#inspector select[data-asset] option')).map(o=>o.value).join(',')")
    cur = ev("const s=document.querySelector('#inspector select[data-asset]'); return s?s.value:'' ")
    # change texture to a_gem
    act = ev("""const s=document.querySelector('#inspector select[data-asset]'); if(!s)return 'nosel';
        s.value='a_gem'; s.dispatchEvent(new Event('change',{bubbles:true})); return 'set';""")
    time.sleep(0.4)
    now = ev("const e=window.__scene().entities[0]; return e.components.Sprite.texture")
    print(f"hasSelect={has_sel} options={opts} current={cur} action={act} now={now}")
    ok = has_sel and 'a_hero' in opts and 'a_coin' in opts and act=='set' and now=='a_gem'
    print("PASS: asset picker lists ids and updates scene" if ok else "FAIL")
    sys.exit(0 if ok else 1)
finally:
    try: urllib.request.urlopen(urllib.request.Request(BASE+"/session/"+s,method="DELETE"),timeout=15)
    except:pass
