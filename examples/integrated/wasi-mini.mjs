// Minimal, non-blocking WASI (preview1) import set for the integrated module.
// Covers only what Lua's init touches (clock/random/environ/args/fd basics); everything else
// returns ENOSYS. This avoids browser_wasi_shim's poll_oneoff busy-loop, which stalls the main thread.
export function miniWasi(instRef) {
  const view = () => new DataView(instRef.instance.exports.memory.buffer);
  const ENOSYS = 52;
  const OK = 0;
  let seed = 0x12345678;
  return {
    args_sizes_get: (a, b) => { const d = view(); d.setUint32(a, 0, true); d.setUint32(b, 0, true); return OK; },
    args_get: () => OK,
    environ_sizes_get: (a, b) => { const d = view(); d.setUint32(a, 0, true); d.setUint32(b, 0, true); return OK; },
    environ_get: () => OK,
    clock_res_get: (id, p) => { view().setBigUint64(p, 1000n, true); return OK; },
    clock_time_get: (id, prec, p) => { view().setBigUint64(p, BigInt(Date.now()) * 1000000n, true); return OK; },
    random_get: (p, n) => {
      const u = new Uint8Array(instRef.instance.exports.memory.buffer, p, n);
      for (let i = 0; i < n; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; u[i] = seed & 0xff; }
      return OK;
    },
    sched_yield: () => OK,
    fd_write: (fd, iovs, len, nwritten) => {
      const d = view();
      const u = new Uint8Array(instRef.instance.exports.memory.buffer);
      let total = 0;
      for (let i = 0; i < len; i++) {
        const base = d.getUint32(iovs + i * 8, true);
        const l = d.getUint32(iovs + i * 8 + 4, true);
        if (fd === 1 || fd === 2) console.log(new TextDecoder().decode(u.subarray(base, base + l)));
        total += l;
      }
      d.setUint32(nwritten, total, true);
      return OK;
    },
    fd_read: (fd, iovs, len, nread) => { view().setUint32(nread, 0, true); return OK; }, // EOF, never block
    fd_close: () => OK,
    fd_fdstat_get: (fd, p) => { const d = view(); d.setUint8(p, 2); d.setUint16(p + 2, 0, true); d.setBigUint64(p + 8, 0n, true); d.setBigUint64(p + 16, 0n, true); return OK; },
    fd_fdstat_set_flags: () => OK,
    fd_seek: (fd, off, whence, out) => { view().setBigUint64(out, 0n, true); return OK; },
    fd_prestat_get: () => ENOSYS,
    fd_prestat_dir_name: () => ENOSYS,
    fd_renumber: () => OK,
    path_open: () => ENOSYS,
    path_remove_directory: () => ENOSYS,
    path_rename: () => ENOSYS,
    path_unlink_file: () => ENOSYS,
    proc_exit: (c) => { throw new Error('proc_exit ' + c); },
  };
}
