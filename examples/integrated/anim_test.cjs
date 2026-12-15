const {WASI}=require("node:wasi"); const fs=require("fs");
const w=new WASI({version:"preview1",args:[],env:{},preopens:{}});
const inst=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync("integrated.wasm")),{wasi_snapshot_preview1:w.wasiImport});
w.initialize(inst); const ex=inst.exports;
function put(s){const b=new TextEncoder().encode(s);const pg=Math.ceil(b.length/65536)+1;ex.memory.grow(pg);const base=ex.memory.buffer.byteLength-pg*65536;new Uint8Array(ex.memory.buffer).set(b,base);return [base,b.length];}
const g=JSON.parse(fs.readFileSync("game.json","utf8"));
const [b,l]=put(JSON.stringify(g)); const n=ex.load_scene_json(b,l);
function name(i){const k=Number(ex.entity_json(i));return JSON.parse(Buffer.from(new Uint8Array(ex.memory.buffer,Number(ex.tex_ptr()),k)).toString()).name;}
let sp=-1;for(let i=0;i<n;i++)if(name(i)==="sparkle1")sp=i;
const frames=[];
for(let k=0;k<12;k++){ for(let t=0;t<6;t++) ex.tick(1/60); frames.push(ex.body_frame(sp)); }
console.log("sparkle frame over time:", frames.join(","));
console.log("PASS:", new Set(frames).size>1 ? "animation advances" : "static (FAIL)");
