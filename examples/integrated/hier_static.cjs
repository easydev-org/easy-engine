const {WASI}=require("node:wasi"); const fs=require("fs");
const w=new WASI({version:"preview1",args:[],env:{},preopens:{}});
const inst=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync("integrated.wasm")),{wasi_snapshot_preview1:w.wasiImport});
w.initialize(inst); const ex=inst.exports;
function put(s){const b=new TextEncoder().encode(s);const pg=Math.ceil(b.length/65536)+1;ex.memory.grow(pg);const base=ex.memory.buffer.byteLength-pg*65536;new Uint8Array(ex.memory.buffer).set(b,base);return [base,b.length];}
const g=JSON.parse(fs.readFileSync("game.json","utf8"));
const pkg=JSON.stringify(g); const [b,l]=put(pkg);
const n=ex.load_scene_json(b,l);
// find wall1 and the flag by name via entity_json
function name(i){const k=Number(ex.entity_json(i));const s=Buffer.from(new Uint8Array(ex.memory.buffer,Number(ex.tex_ptr()),k)).toString();return JSON.parse(s).name;}
let wall=-1,flag=-1;
for(let i=0;i<n;i++){const nm=name(i); if(nm==="wall1")wall=i; if(nm==="wall1_flag")flag=i;}
ex.tick(0.016);
console.log("wall1 world:", ex.body_x(wall), ex.body_y(wall));
console.log("flag  world:", ex.body_x(flag), ex.body_y(flag), "(expect wall + (0,-60))");
// move: wall1 is static; move the flag by nudging its parent? parents are static here.
console.log("PASS:", Math.abs(ex.body_x(flag)-ex.body_x(wall))<1 && Math.abs((ex.body_y(flag)-ex.body_y(wall))+60)<1 ? "child world = parent + local" : "FAIL");
