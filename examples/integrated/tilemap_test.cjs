const {WASI}=require("node:wasi"); const fs=require("fs");
const w=new WASI({version:"preview1",args:[],env:{},preopens:{}});
const inst=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync("integrated.wasm")),{wasi_snapshot_preview1:w.wasiImport});
w.initialize(inst); const ex=inst.exports;
function put(s){const b=new TextEncoder().encode(s);const pg=Math.ceil(b.length/65536)+1;ex.memory.grow(pg);const base=ex.memory.buffer.byteLength-pg*65536;new Uint8Array(ex.memory.buffer).set(b,base);return [base,b.length];}
const g=JSON.parse(fs.readFileSync("game.json","utf8"));const [b,l]=put(JSON.stringify(g));
const n=ex.load_scene_json(b,l);
console.log("tilemaps:",Number(ex.tilemap_count()),"cols:",Number(ex.tilemap_cols(0)),"rows:",Number(ex.tilemap_rows(0)),"tile:",Number(ex.tilemap_tile(0)));
console.log("tile at (0,5) floor:",Number(ex.tilemap_at(0,0,5))," at (0,0) empty:",Number(ex.tilemap_at(0,0,0)));
// drop a body onto the floor: place player above the floor row (y=5*32=160) and let it fall into it
const p=g.scene.entities.find(e=>e.name==="player"); p.components.Transform.x=100; p.components.Transform.y=100;
const [b2,l2]=put(JSON.stringify(g)); ex.load_scene_json(b2,l2); // reload with player repositioned
// drive down for 1.5s
ex.set_input(false,false,false,true,false);
for(let k=0;k<90;k++) ex.tick(1/60);
const py=ex.body_y(0);
console.log("player y after falling:", py.toFixed(1), "(floor top y=160; should stop with bottom near 160)");
console.log("PASS:", py < 160 ? "stopped on/near floor (not through)" : "FAIL fell through");
