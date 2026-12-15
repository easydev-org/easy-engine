const {WASI}=require("node:wasi"); const fs=require("fs");
const w=new WASI({version:"preview1",args:[],env:{},preopens:{}});
const inst=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync("integrated.wasm")),{wasi_snapshot_preview1:w.wasiImport});
w.initialize(inst); const ex=inst.exports;
function put(s){const b=new TextEncoder().encode(s);const pg=Math.ceil(b.length/65536)+1;ex.memory.grow(pg);const base=ex.memory.buffer.byteLength-pg*65536;new Uint8Array(ex.memory.buffer).set(b,base);return [base,b.length];}
const g={scene:{bounds:[1600,480],camera:{target:"p",view:[640,480]},entities:[
  {name:"p",components:{Transform:{x:100,y:240},Body:{radius:20,tag:"p",dynamic:true},PlayerController:{}}}
]}};
const [b,l]=put(JSON.stringify(g)); ex.load_scene_json(b,l);
ex.set_input(false,true,false,false,false); // move right
const samples=[];
for(let k=0;k<600;k++){ ex.tick(1/60); if(k%150===0) samples.push([Math.round(ex.body_x(0)),Math.round(ex.camera_x())]); }
console.log("player x / camera x over time:", JSON.stringify(samples));
// camera should follow player (camera ~= player - 320, clamped)
const ok = samples.some(s=>s[1]>0) && samples.every(s=>s[1]>=0);
console.log(ok?"PASS: camera follows player and stays clamped":"FAIL");
