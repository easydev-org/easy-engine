// P2 — BINARY FRAME CODEC. Replaces the JSON-over-WebSocket frames with a compact, self-describing binary
// encoding of the two things that cross the wire: a GameView (server→client) and an intent (client→server).
//
// Design goals:
//  - LOSSLESS round-trip with the JSON shapes the engine already produces (so no game/UI rewrite).
//  - Smaller + faster to parse than JSON for the hot path (state broadcast every intent).
//  - Self-describing: a 1-byte frame kind, then a generic value encoding. No schema per game.
//
// Frame: [u8 kind][value...]   kind 1 = view, 2 = intent, 3 = generic value (tests/tools)
// Value encoding (tag byte + payload):
//   0 null | 1 false | 2 true | 3 f64 | 4 i32(varint-ish: zigzag) | 5 string(len+utf8)
//   6 array(len + values) | 7 object(len + [keyString, value]*) | 8 u8-bytes(len + bytes)
// Strings/arrays/objects use a varint length (LEB128). Object keys are short strings so this is compact.
//
// This module is transport-only: it never changes game semantics, so the JSON and binary paths are
// interchangeable and are proven equivalent by round-trip tests over real views from every game.

const VERSION = 1;
export const FRAME_VIEW = 1;
export const FRAME_INTENT = 2;
export const FRAME_VALUE = 3;

// ---------- writer ----------
class Writer {
  buf: Uint8Array;
  pos = 0;
  constructor(cap = 1024) { this.buf = new Uint8Array(cap); }
  ensure(n: number) {
    if (this.pos + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.pos + n) cap *= 2;
    const nb = new Uint8Array(cap); nb.set(this.buf.subarray(0, this.pos)); this.buf = nb;
  }
  u8(b: number) { this.ensure(1); this.buf[this.pos++] = b & 0xff; }
  varint(n: number) { // LEB128, non-negative
    let v = n >>> 0;
    do { let byte = v & 0x7f; v >>>= 7; if (v) byte |= 0x80; this.u8(byte); } while (v);
  }
  zigzag(n: number) { const v = (n << 1) ^ (n >> 31); this.varint(v >>> 0); }
  f64(n: number) { this.ensure(8); new DataView(this.buf.buffer).setFloat64(this.pos, n, true); this.pos += 8; }
  str(s: string) { const b = new TextEncoder().encode(s); this.varint(b.length); this.ensure(b.length); this.buf.set(b, this.pos); this.pos += b.length; }
  bytes(b: Uint8Array) { this.varint(b.length); this.ensure(b.length); this.buf.set(b, this.pos); this.pos += b.length; }
  finish(): Uint8Array { return this.buf.subarray(0, this.pos).slice(); }
}

// ---------- reader ----------
class Reader {
  buf: Uint8Array;
  pos = 0;
  constructor(b: Uint8Array) { this.buf = b; }
  eof() { return this.pos >= this.buf.length; }
  u8(): number { if (this.pos >= this.buf.length) throw new Error('binary: eof'); return this.buf[this.pos++]!; }
  varint(): number { let shift = 0, result = 0; for (;;) { const byte = this.u8(); result |= (byte & 0x7f) << shift; if (!(byte & 0x80)) break; shift += 7; if (shift > 35) throw new Error('binary: varint too long'); } return result >>> 0; }
  zigzag(): number { const v = this.varint(); return (v >>> 1) ^ -(v & 1); }
  f64(): number { if (this.pos + 8 > this.buf.length) throw new Error('binary: eof'); const n = new DataView(this.buf.buffer, this.buf.byteOffset).getFloat64(this.pos, true); this.pos += 8; return n; }
  str(): string { const len = this.varint(); if (this.pos + len > this.buf.length) throw new Error('binary: eof str'); const s = new TextDecoder().decode(this.buf.subarray(this.pos, this.pos + len)); this.pos += len; return s; }
  bytes(): Uint8Array { const len = this.varint(); if (this.pos + len > this.buf.length) throw new Error('binary: eof bytes'); const b = this.buf.subarray(this.pos, this.pos + len).slice(); this.pos += len; return b; }
}

// ---------- generic value encode/decode ----------
export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };

function writeValue(w: Writer, v: unknown): void {
  if (v === null || v === undefined) { w.u8(0); return; }
  if (v === true) { w.u8(2); return; }
  if (v === false) { w.u8(1); return; }
  const t = typeof v;
  if (t === 'number') {
    const n = v as number;
    if (Number.isInteger(n) && n >= -2147483648 && n <= 2147483647) { w.u8(4); w.zigzag(n); }
    else { w.u8(3); w.f64(n); }
    return;
  }
  if (t === 'string') { w.u8(5); w.str(v as string); return; }
  if (Array.isArray(v)) { w.u8(6); w.varint(v.length); for (const x of v) writeValue(w, x); return; }
  if (v instanceof Uint8Array) { w.u8(8); w.bytes(v); return; }
  // plain object (insertion order preserved — matches JSON)
  w.u8(7); const obj = v as Record<string, unknown>; const keys = Object.keys(obj); w.varint(keys.length);
  for (const k of keys) { w.str(k); writeValue(w, obj[k]); }
}

function readValue(r: Reader): JsonValue {
  const tag = r.u8();
  switch (tag) {
    case 0: return null;
    case 1: return false;
    case 2: return true;
    case 3: return r.f64();
    case 4: return r.zigzag();
    case 5: return r.str();
    case 6: { const n = r.varint(); const a: JsonValue[] = []; for (let i = 0; i < n; i++) a.push(readValue(r)); return a; }
    case 7: { const n = r.varint(); const o: Record<string, JsonValue> = {}; for (let i = 0; i < n; i++) { const k = r.str(); o[k] = readValue(r); } return o; }
    case 8: return r.bytes() as unknown as JsonValue;
    default: throw new Error(`binary: bad tag ${tag}`);
  }
}

// ---------- public API ----------
export function encodeValue(v: unknown): Uint8Array { const w = new Writer(); writeValue(w, v); return w.finish(); }
export function decodeValue(b: Uint8Array): JsonValue { const r = new Reader(b); const v = readValue(r); if (!r.eof()) throw new Error('binary: trailing bytes'); return v; }

export function encodeView(view: Record<string, unknown>): Uint8Array { const w = new Writer(); w.u8(VERSION); w.u8(FRAME_VIEW); writeValue(w, view); return w.finish(); }
export function decodeView(b: Uint8Array): Record<string, unknown> { const r = new Reader(b); const ver = r.u8(); if (ver !== VERSION) throw new Error(`binary: version ${ver}`); const kind = r.u8(); if (kind !== FRAME_VIEW) throw new Error(`binary: not a view frame (${kind})`); return readValue(r) as Record<string, unknown>; }

export function encodeIntent(msg: Record<string, unknown>): Uint8Array { const w = new Writer(); w.u8(VERSION); w.u8(FRAME_INTENT); writeValue(w, msg); return w.finish(); }
export function decodeIntent(b: Uint8Array): Record<string, unknown> { const r = new Reader(b); const ver = r.u8(); if (ver !== VERSION) throw new Error(`binary: version ${ver}`); const kind = r.u8(); if (kind !== FRAME_INTENT) throw new Error(`binary: not an intent frame (${kind})`); return readValue(r) as Record<string, unknown>; }

/** Frame kind of a buffer (after the version byte), or -1 if it doesn't look like a codec frame. */
export function frameKind(b: Uint8Array): number { if (b.length < 2 || b[0] !== VERSION) return -1; return b[1]!; }

/** Canonical JSON of a value (stable enough for equality checks in tests/tools). */
export function canonical(v: unknown): string { return JSON.stringify(v); }
