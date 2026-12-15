const {WASI}=require("node:wasi"); const fs=require("fs");
const w=new WASI({version:"preview1",args:[],env:{},preopens:{}});
const inst=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync("integrated.wasm")),{wasi_snapshot_preview1:w.wasiImport});
w.initialize(inst); const ex=inst.exports;
function put(s){const b=new TextEncoder().encode(s);const pg=Math.ceil(b.length/65536)+1;ex.memory.grow(pg);const base=ex.memory.buffer.byteLength-pg*65536;new Uint8Array(ex.memory.buffer).set(b,base);return [base,b.length];}
const g=JSON.parse(fs.readFileSync("game.json","utf8"));
// put player exactly on a coin
for(const e of g.scene.entities) if(e.name==="player"){e.components.Transform.x=520;e.components.Transform.y=120;}
const [b,l]=put(JSON.stringify(g)); ex.load_scene_json(b,l);
ex.clear_sounds();
ex.tick(1/60);
const n=Number(ex.sound_count());
let names=[]; for(let i=0;i<n;i++){const k=Number(ex.sound_name(i));names.push(Buffer.from(new Uint8Array(ex.memory.buffer,Number(ex.tex_ptr()),k)).toString());}
console.log("sounds queued after collecting:",n, names);
console.log("PASS:", n>0 && names.includes("coin") ? "play_sound queued on collect" : "FAIL");
