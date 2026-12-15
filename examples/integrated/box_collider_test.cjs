const {WASI}=require("node:wasi"); const fs=require("fs");
const w=new WASI({version:"preview1",args:[],env:{},preopens:{}});
const inst=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync("integrated.wasm")),{wasi_snapshot_preview1:w.wasiImport});
w.initialize(inst); const ex=inst.exports;
function put(s){const b=new TextEncoder().encode(s);const pg=Math.ceil(b.length/65536)+1;ex.memory.grow(pg);const base=ex.memory.buffer.byteLength-pg*65536;new Uint8Array(ex.memory.buffer).set(b,base);return [base,b.length];}
// player (circle r20) tries to walk right into a box wall (hw32) at (200,200)
const g={scene:{bounds:[640,480],entities:[
  {name:"p",components:{Transform:{x:150,y:200},Body:{radius:20,tag:"player",dynamic:true},PlayerController:{}}},
  {name:"box",components:{Transform:{x:200,y:200},Body:{hw:32,hh:32,tag:"wall",dynamic:false,solid:true}}}
]}};
const [b,l]=put(JSON.stringify(g)); ex.load_scene_json(b,l);
// drive right into the wall
ex.set_input(false,true,false,false,false);
for(let k=0;k<180;k++) ex.tick(1/60);
const px=ex.body_x(0);
console.log("player x after pushing right into box:", px.toFixed(1), "(box left face at 168; player r20 => x should stop ~148)");
console.log("PASS:", px < 168 ? "blocked by box (did not pass through)" : "FAIL passed through");
