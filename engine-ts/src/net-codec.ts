// P2 — THE WIRE CODEC. Every WebSocket frame is one binary frame:
//     [u8 version=1][u8 frameKind][ MessagePack(value) ]
// frameKind: 1 = view (server→client), 2 = intent (client→server), 3 = control (join/joined/error/audit…),
//            4 = generic value (tests/tools).
//
// The value encoding is MessagePack (@msgpack/msgpack, a mature, cross-language standard library) — we do
// NOT hand-roll a codec. MessagePack is transparent over arbitrary JSON-like structures (arrays/objects/
// numbers/strings/booleans/null), which is exactly what a GameView/intent is, and it is compact + fast.
import { encode as mpEncode, decode as mpDecode } from '@msgpack/msgpack';

const VERSION = 1;
export const FRAME_VIEW = 1;
export const FRAME_INTENT = 2;
export const FRAME_CONTROL = 3;
export const FRAME_VALUE = 4;

export type WireValue = null | boolean | number | string | WireValue[] | { [k: string]: WireValue } | Uint8Array;

function frame(kind: number, value: unknown): Uint8Array {
  const body = mpEncode(value);
  const out = new Uint8Array(2 + body.length);
  out[0] = VERSION; out[1] = kind;
  out.set(body, 2);
  return out;
}

function unframe(b: Uint8Array, expect: number): Record<string, unknown> {
  if (b.length < 2) throw new Error('wire: frame too short');
  if (b[0] !== VERSION) throw new Error(`wire: version ${b[0]} != ${VERSION}`);
  if (b[1] !== expect) throw new Error(`wire: expected kind ${expect}, got ${b[1]}`);
  return mpDecode(b.subarray(2)) as Record<string, unknown>;
}

export function encodeValue(v: unknown): Uint8Array { return frame(FRAME_VALUE, v); }
export function decodeValue(b: Uint8Array): WireValue { return mpDecode(b.subarray(2)) as WireValue; }

export function encodeView(o: Record<string, unknown>): Uint8Array { return frame(FRAME_VIEW, o); }
export function decodeView(b: Uint8Array): Record<string, unknown> { return unframe(b, FRAME_VIEW); }

export function encodeIntent(o: Record<string, unknown>): Uint8Array { return frame(FRAME_INTENT, o); }
export function decodeIntent(b: Uint8Array): Record<string, unknown> { return unframe(b, FRAME_INTENT); }

export function encodeControl(o: Record<string, unknown>): Uint8Array { return frame(FRAME_CONTROL, o); }
export function decodeControl(b: Uint8Array): Record<string, unknown> { return unframe(b, FRAME_CONTROL); }

/** Frame kind of a buffer (after the version byte), or -1 if it isn't a wire frame. */
export function frameKind(b: Uint8Array): number { if (b.length < 2 || b[0] !== VERSION) return -1; return b[1]!; }

