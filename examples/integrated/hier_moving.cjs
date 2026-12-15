const {WASI}=require("node:wasi"); const fs=require("fs");
const w=new WASI({version:"preview1",args:[],env:{},preopens:{}});
const inst=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync("integrated.wasm")),{wasi_snapshot_preview1:w.wasiImport});
w.initialize(inst); const ex=inst.exports;
function put(s){const b=new TextEncoder().encode(s);const pg=Math.ceil(b.length/65536)+1;ex.memory.grow(pg);const base=ex.memory.buffer.byteLength-pg*65536;new Uint8Array(ex.memory.buffer).set(b,base);return [base,b.length];}
const g={scene:{entities:[
  {name:"p",components:{Transform:{x:100,y:100,vx:60}}},
  {name:"c",parent:"p",components:{Transform:{x:10,y:0}}}
]}};
const pkg=JSON.stringify(g); const [b,l]=put(pkg);
const n=ex.load_scene_json(b,l);
function name(i){const k=Number(ex.entity_json(i));const s=Buffer.from(new Uint8Array(ex.memory.buffer,Number(ex.tex_ptr()),k)).toString();return JSON.parse(s).name;}
let p=-1,c=-1;for(let i=0;i<n;i++){const nm=name(i);if(nm==="p")p=i;if(nm==="c")c=i;}
for(let k=0;k<30;k++)ex.tick(1/60);
console.log("parent world:",ex.body_x(p).toFixed(2),"(moved from 100)");
console.log("child world :",ex.body_x(c).toFixed(2),"= parent + 10 (should track)");
const ok=Math.abs((ex.body_x(c)-ex.body_x(p))-10)<0.5 && ex.body_x(p)>100;
console.log(ok?"PASS: child follows moving parent":"FAIL");
