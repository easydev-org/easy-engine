const {WASI}=require("node:wasi"); const fs=require("fs");
const w=new WASI({version:"preview1",args:[],env:{},preopens:{}});
const inst=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync("integrated.wasm")),{wasi_snapshot_preview1:w.wasiImport});
w.initialize(inst); const ex=inst.exports;
function put(s){const b=new TextEncoder().encode(s);const pg=Math.ceil(b.length/65536)+1;ex.memory.grow(pg);const base=ex.memory.buffer.byteLength-pg*65536;new Uint8Array(ex.memory.buffer).set(b,base);return [base,b.length];}
const g=JSON.parse(fs.readFileSync("game.json","utf8"));
// put the player on the FIRST coin by name (positions changed when the level widened)
const coin=g.scene.entities.find(e=>e.from==="Coin");
const cpos=coin.components.Transform;
for(const e of g.scene.entities) if(e.name==="player"){e.components.Transform.x=cpos.x;e.components.Transform.y=cpos.y;}
const [b,l]=put(JSON.stringify(g)); ex.load_scene_json(b,l);
const c0=Number(ex.count_tag(put("coin")[0],4));
ex.tick(1/60);
const c1=Number(ex.count_tag(put("coin")[0],4));
const sc=Number(ex.state_i64(put("score")[0],5));
console.log("coins",c0,"->",c1,"score",sc);
console.log(c1===c0-1 && sc===1 ? "PASS: coin collected (+score, despawn)" : "FAIL");
