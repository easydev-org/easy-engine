// Shared test helper: a tiny WebSocket client that speaks the BINARY wire protocol (net-codec).
// Tests use this instead of raw JSON so they exercise the real transport.
import WebSocket from 'ws';
import { encodeControl, encodeIntent, decodeView, decodeControl, frameKind, FRAME_VIEW, FRAME_CONTROL } from '../dist/net-codec.js';

export function connect(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  const msgs = []; let waiters = [];
  ws.on('message', (raw) => {
    const bytes = new Uint8Array(raw);
    const kind = frameKind(bytes);
    let m;
    try {
      if (kind === FRAME_VIEW) m = decodeView(bytes);
      else if (kind === FRAME_CONTROL) m = decodeControl(bytes);
      else return;
    } catch { return; }
    msgs.push(m);
    const keep = [];
    for (const w of waiters) { if (w.pred(m)) { clearTimeout(w.t); w.res(m); } else keep.push(w); }
    waiters = keep;
  });
  const next = (pred) => new Promise((res, rej) => { const f = msgs.find(pred); if (f) return res(f); const t = setTimeout(() => { waiters = waiters.filter((w) => w.t !== t); rej(new Error('timeout')); }, 4000); waiters.push({ pred, res, rej, t }); });
  return {
    ws, msgs, next,
    // a control message (join/spectate/audit/restart/pass-as-control...)
    send: (o) => ws.send(encodeControl(o)),
    // an intent frame
    intent: (msg) => ws.send(encodeIntent(msg)),
    open: () => new Promise((r) => ws.on('open', r)),
  };
}

export { encodeControl, encodeIntent, decodeView, decodeControl };
