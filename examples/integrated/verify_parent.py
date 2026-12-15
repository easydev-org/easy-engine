#!/usr/bin/env python3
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
    # click somewhere in the canvas center to select *something* then look for the parent select
    present = ev("return !!document.querySelector('#inspector select[data-parent]')")
    # try selecting each entity by clicking its position until we get one with a parent select
    got = present
    if not got:
        for i in range(10):
            ev(f"""(()=>{{const ex=window.__ex,r=document.querySelector('canvas').getBoundingClientRect();
              document.querySelector('canvas').dispatchEvent(new MouseEvent('click',{{clientX:r.left+ex.body_x({i})*(r.width/640),clientY:r.top+ex.body_y({i})*(r.height/480),bubbles:true}}));}})()""")
            time.sleep(0.2)
            if ev("return !!document.querySelector('#inspector select[data-parent]')"):
                got=True; break
    # change the parent of whatever is selected to 'wall1'
    act = ev("""const s=document.querySelector('#inspector select[data-parent]'); if(!s)return 'nosel';
        const before=window.__selected.name; s.value='wall1'; s.dispatchEvent(new Event('change',{bubbles:true})); return before;""")
    time.sleep(0.4)
    readback = ev("""const s=document.querySelector('#inspector select[data-parent]'); const e=s?window.__scene().entities.find(x=>x.name===s.dataset.parent):null; return e?e.parent:null;""")
    print(f"parentSelectPresent={got} changed={act} now_parent_of_selected={readback}")
    ok = got and act not in ('nosel',) and readback=='wall1'
    print("PASS: editor parent dropdown sets scene parent" if ok else "FAIL")
    sys.exit(0 if ok else 1)
finally:
    try: urllib.request.urlopen(urllib.request.Request(BASE+"/session/"+s,method="DELETE"),timeout=15)
    except:pass
