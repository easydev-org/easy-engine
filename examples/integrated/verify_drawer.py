import json,time,urllib.request,sys
B="http://127.0.0.1:4444";U="https://8080--pixi-2d.sandbox.10.199.64.20.nip.io/examples/integrated/index.html"
def p(x,b,t=40):
    r=urllib.request.Request(B+x,data=json.dumps(b).encode(),headers={"Content-Type":"application/json"})
    return json.load(urllib.request.urlopen(r,timeout=t))["value"]
c={"capabilities":{"alwaysMatch":{"browserName":"chrome","acceptInsecureCerts":True,"goog:chromeOptions":{"args":["--ignore-certificate-errors","--no-sandbox","--enable-unsafe-swiftshader"]}}}}
s=p("/session",c)["sessionId"]
def ev(js,t=12):return p("/session/"+s+"/execute/sync",{"script":js,"args":[]},t=t)
try:
    p("/session/"+s+"/url",{"url":U},t=25);p("/session/"+s+"/timeouts",{"script":8000},t=8)
    for _ in range(30):
        time.sleep(0.3)
        try:
            if ev("return !!(window.__lastLoad)"):break
        except Exception:pass
    # step: read count, then per-index name via separate call
    n=ev("return window.__ex.body_count()")
    idx=-1
    for i in range(int(n)):
        nm=ev(f"const k=Number(window.__ex.entity_json({i}));return JSON.parse(new TextDecoder().decode(new Uint8Array(window.__ex.memory.buffer,Number(window.__ex.tex_ptr()),k))).name")
        if nm=='wall1': idx=i; break
    print("wall1 idx:",idx)
    # click it
    ev(f"""const ex=window.__ex,r=document.querySelector('canvas').getBoundingClientRect();
      document.querySelector('canvas').dispatchEvent(new MouseEvent('click',{{clientX:r.left+ex.body_x({idx})*(r.width/640),clientY:r.top+ex.body_y({idx})*(r.height/480),bubbles:true}}));return 1""")
    time.sleep(0.3)
    shape1=ev("const s=document.querySelector('#inspector select[data-shape]'); return s?s.value:'none'")
    fields1=ev("return Array.from(document.querySelectorAll('#inspector input[data-comp]')).filter(i=>i.dataset.comp==='Body').map(i=>i.dataset.field).join(',')")
    ev("const s=document.querySelector('#inspector select[data-shape]'); s.value='circle'; s.dispatchEvent(new Event('change',{bubbles:true})); return 1")
    time.sleep(0.4)
    fields2=ev("return Array.from(document.querySelectorAll('#inspector input[data-comp]')).filter(i=>i.dataset.comp==='Body').map(i=>i.dataset.field).join(',')")
    body=ev("return JSON.stringify(window.__scene().entities.find(e=>e.name==='wall1').components.Body)")
    print(f"shape={shape1} fields={fields1} -> circle fields={fields2} Body={body}")
    ok = shape1=='box' and 'hw' in fields1 and 'hh' in fields1 and 'radius' in fields2 and '"radius"' in body and '"hw"' not in body
    print("PASS: Body drawer toggles circle/box" if ok else "FAIL")
    sys.exit(0 if ok else 1)
finally:
    try: urllib.request.urlopen(urllib.request.Request(B+"/session/"+s,method="DELETE"),timeout=15)
    except:pass
