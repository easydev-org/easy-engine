// W0 PoC — minimal AssemblyScript module proving the wasm ABI we'll use for game logic packs.
// Exports: alloc(len) / free(ptr), create(seed, seats) -> gameId, intent(gameId, seat, msgPtr) -> code,
// view(gameId, seat) -> ptr to a length-prefixed UTF-8 JSON string in linear memory.
// Strings cross the boundary as: [u32 length][utf8 bytes] — the host reads length then bytes.
//
// This file only proves the toolchain + ABI plumbing (no game rules yet).

// bump allocator over a static arena (simple, deterministic; good enough for a PoC)
let bump: usize = 1024;               // leave page 0 headroom for the shadow stack
export function alloc(len: i32): usize {
  const p = bump;
  bump = (bump + (len as usize) + 7) & ~7; // 8-byte align
  return p;
}

// store a length-prefixed utf8 string in memory, return its pointer
function putString(s: string): usize {
  const bytes = String.UTF8.encode(s, false);
  const len = bytes.byteLength;
  const p = alloc(4 + len);
  store<u32>(p, len);
  memory.copy(p + 4, changetype<usize>(bytes), len);
  return p;
}

let nextGame: i32 = 1;
let seeds: Map<i32, i32> = new Map();

export function create(seed: i32, seats: i32): i32 {
  const id = nextGame++;
  seeds.set(id, seed + seats * 1000);
  return id;
}

// intent: returns 0 on ok, 1 on error. (No rules yet — just echoes acceptance.)
export function intent(gameId: i32, seat: i32, _msgPtr: usize): i32 {
  if (!seeds.has(gameId)) return 1;
  if (seat < 0) return 1;
  return 0;
}

// view: returns a pointer to the length-prefixed JSON string
export function view(gameId: i32, seat: i32): usize {
  const seed = seeds.has(gameId) ? seeds.get(gameId) : -1;
  return putString('{"game":"poc","seat":' + seat.toString() + ',"seed":' + seed.toString() + '}');
}
