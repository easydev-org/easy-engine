// P4 — production hardening primitives: per-connection RATE LIMITING, an append-only INTENT AUDIT LOG, and
// (for .wasm packs) a REPLAY/ANTI-CHEAT spot-check helper. These are transport/ops concerns, kept separate
// from game logic so any GameModule (TS or .wasm) gets them for free.

/** Token-bucket rate limiter: `capacity` tokens, refilled at `refillPerSec`. `take()` returns true if a token
 *  was available. Time is injectable for deterministic tests. */
export class RateLimiter {
  private tokens: number;
  private last: number;
  constructor(private capacity: number, private refillPerSec: number, private now: () => number = () => Date.now()) {
    this.tokens = capacity;
    this.last = now();
  }
  /** Try to consume `n` tokens; returns false (and consumes nothing) when insufficient. */
  take(n = 1): boolean {
    const t = this.now();
    const elapsed = Math.max(0, t - this.last) / 1000;
    this.last = t;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerSec);
    if (this.tokens >= n) { this.tokens -= n; return true; }
    return false;
  }
  get available(): number { return this.tokens; }
}

export interface AuditEntry { seq: number; room: string; seat: number; game: string; msg: Record<string, unknown>; ok: boolean; reason?: string; at: number }

/** Append-only intent audit log per room. Rejects (ok=false) are recorded too — useful for abuse detection. */
export class AuditLog {
  private entries: AuditEntry[] = [];
  private cap: number;
  private now: () => number;
  constructor(cap = 10000, now: () => number = () => Date.now()) { this.cap = cap; this.now = now; }
  record(e: Omit<AuditEntry, 'at'>): void {
    this.entries.push({ ...e, at: this.now() });
    if (this.entries.length > this.cap) this.entries.splice(0, this.entries.length - this.cap);
  }
  all(): readonly AuditEntry[] { return this.entries; }
  bySeat(seat: number): AuditEntry[] { return this.entries.filter((e) => e.seat === seat); }
  rejections(): AuditEntry[] { return this.entries.filter((e) => !e.ok); }
  size(): number { return this.entries.length; }
  /** Rejection rate in [0,1] — a crude abuse signal (many bad intents from one seat). */
  rejectionRate(seat?: number): number {
    const list = seat === undefined ? this.entries : this.bySeat(seat);
    if (list.length === 0) return 0;
    return list.filter((e) => !e.ok).length / list.length;
  }
}

/** A deterministic digest of an intent log, so a client's claimed final state can be compared cheaply. */
export function digestLog(log: { seat: number; msg: Record<string, unknown> }[]): string {
  // FNV-1a over the canonical JSON of the log — stable, dependency-free.
  const s = JSON.stringify(log);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
