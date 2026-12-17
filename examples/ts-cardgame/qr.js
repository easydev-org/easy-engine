// P3 — dependency-free QR code generator (byte mode, EC level L, versions 1..10).
// Used for the mDNS fallback: when multicast discovery is blocked (phones / enterprise Wi-Fi), the LAN host
// shows a QR of the join URL and guests scan it to join by IP.
//
// Port of the well-known qrcode-generator algorithm (Kazuhiko Arase, MIT) — the same structure used by most
// JS QR libs — reduced to byte mode + EC level L + versions 1..10, with the mask chosen by the standard
// penalty rules. Output is a boolean module matrix (true = dark).
// ---------- Galois field / Reed-Solomon ----------
const EXP = new Uint8Array(256);
const LOG = new Uint8Array(256);
(() => {
    let x = 1;
    for (let i = 0; i < 255; i++) {
        EXP[i] = x;
        LOG[x] = i;
        x <<= 1;
        if (x & 0x100)
            x ^= 0x11d;
    }
})();
function gexp(n) { while (n < 0)
    n += 255; while (n >= 256)
    n -= 255; return EXP[n]; }
function glog(n) { if (n < 1)
    throw new Error('glog'); return LOG[n]; }
function gmul(a, b) { if (a === 0 || b === 0)
    return 0; return EXP[(LOG[a] + LOG[b]) % 255]; }
function rsGenPoly(ecLen) {
    let poly = [1];
    for (let i = 0; i < ecLen; i++) {
        const next = new Array(poly.length + 1).fill(0);
        for (let j = 0; j < poly.length; j++) {
            next[j] ^= poly[j];
            next[j + 1] ^= gmul(poly[j], gexp(i));
        }
        poly = next;
    }
    return poly;
}
function rsEncode(data, ecLen) {
    const gen = rsGenPoly(ecLen);
    const res = new Array(ecLen).fill(0);
    for (const d of data) {
        const factor = d ^ res[0];
        res.shift();
        res.push(0);
        for (let i = 0; i < ecLen; i++)
            res[i] = res[i] ^ gmul(gen[i + 1], factor);
    }
    return res;
}
// EC level L, versions 1..10: [totalDataCodewords, ecCodewordsPerBlock, numBlocks]
const EC_L = [
    [0, 0, 0], [19, 7, 1], [34, 10, 1], [55, 15, 1], [80, 20, 1], [108, 26, 1],
    [136, 18, 2], [156, 20, 2], [194, 24, 2], [232, 30, 2], [274, 18, 4],
];
const ALIGN = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const lenBits = (v) => (v <= 9 ? 8 : 16);
const dataBitsCap = (v) => EC_L[v][0] * 8;
const capacityBytes = (v) => Math.floor((dataBitsCap(v) - 4 - lenBits(v)) / 8);
function chooseVersion(n) { for (let v = 1; v <= 10; v++)
    if (capacityBytes(v) >= n)
        return v; throw new Error('qr: too long'); }
function buildCodewords(bytes, v) {
    const bits = [];
    const push = (val, n) => { for (let i = n - 1; i >= 0; i--)
        bits.push((val >> i) & 1); };
    push(0b0100, 4);
    push(bytes.length, lenBits(v));
    for (const b of bytes)
        push(b, 8);
    const cap = dataBitsCap(v);
    for (let i = 0; i < 4 && bits.length < cap; i++)
        bits.push(0);
    while (bits.length % 8 !== 0)
        bits.push(0);
    const out = [];
    for (let i = 0; i < bits.length; i += 8) {
        let b = 0;
        for (let j = 0; j < 8; j++)
            b = (b << 1) | bits[i + j];
        out.push(b);
    }
    const pad = [0xec, 0x11];
    let pi = 0;
    while (out.length < EC_L[v][0])
        out.push(pad[pi++ % 2]);
    return out;
}
function interleave(data, v) {
    const [, ecLen, blocks] = EC_L[v];
    const totalData = EC_L[v][0];
    const per = Math.floor(totalData / blocks);
    const dataBlocks = [];
    const ecBlocks = [];
    for (let b = 0; b < blocks; b++) {
        const db = data.slice(b * per, (b + 1) * per);
        dataBlocks.push(db);
        ecBlocks.push(rsEncode(db, ecLen));
    }
    const out = [];
    for (let i = 0; i < per; i++)
        for (let b = 0; b < blocks; b++)
            out.push(dataBlocks[b][i]);
    for (let i = 0; i < ecLen; i++)
        for (let b = 0; b < blocks; b++)
            out.push(ecBlocks[b][i]);
    return out;
}
/** Encode text to a QR matrix (true = dark). */
export function makeQR(text) {
    const bytes = Array.from(new TextEncoder().encode(text));
    const version = chooseVersion(bytes.length);
    const size = version * 4 + 17;
    const data = interleave(buildCodewords(bytes, version), version);
    const mod = Array.from({ length: size }, () => new Array(size).fill(false));
    const fn = Array.from({ length: size }, () => new Array(size).fill(false));
    const set = (r, c, v) => { mod[r][c] = v; fn[r][c] = true; };
    // finder patterns with separators
    const placeFinder = (r0, c0) => {
        for (let dr = -1; dr <= 7; dr++)
            for (let dc = -1; dc <= 7; dc++) {
                const r = r0 + dr, c = c0 + dc;
                if (r < 0 || c < 0 || r >= size || c >= size)
                    continue;
                const dark = (dr >= 0 && dr <= 6 && (dc === 0 || dc === 6)) || (dc >= 0 && dc <= 6 && (dr === 0 || dr === 6)) || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
                set(r, c, dark);
            }
    };
    placeFinder(0, 0);
    placeFinder(0, size - 7);
    placeFinder(size - 7, 0);
    // alignment patterns
    for (const cr of ALIGN[version] ?? [])
        for (const cc of ALIGN[version] ?? []) {
            if ((cr === 6 && cc === 6) || (cr === 6 && cc === size - 7) || (cr === size - 7 && cc === 6))
                continue;
            for (let dr = -2; dr <= 2; dr++)
                for (let dc = -2; dc <= 2; dc++)
                    set(cr + dr, cc + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
    // timing patterns
    for (let i = 8; i < size - 8; i++) {
        if (!fn[6][i])
            set(6, i, i % 2 === 0);
        if (!fn[i][6])
            set(i, 6, i % 2 === 0);
    }
    // reserve format areas (function cells; values stamped later)
    for (let i = 0; i < 9; i++) {
        if (i !== 6) {
            if (!fn[8][i])
                set(8, i, false);
        }
    }
    for (let i = 0; i < 8; i++) {
        if (i !== 6) {
            if (!fn[i][8])
                set(i, 8, false);
        }
    }
    for (let i = 0; i < 8; i++)
        if (!fn[8][size - 1 - i])
            set(8, size - 1 - i, false);
    for (let i = 0; i < 7; i++)
        if (!fn[size - 1 - i][8])
            set(size - 1 - i, 8, false);
    set(size - 8, 8, true); // dark module
    // ---- data placement: two-column zigzag from bottom-right ----
    let inc = -1;
    let row = size - 1;
    let bitIdx = 0;
    const nextBit = () => (bitIdx < data.length * 8 ? ((data[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) === 1 : false), advance = () => { bitIdx++; };
    for (let col = size - 1; col > 0; col -= 2) {
        if (col === 6)
            col = 5;
        for (;;) {
            for (let k = 0; k < 2; k++) {
                const c = col - k;
                if (!fn[row][c]) {
                    mod[row][c] = nextBit();
                    advance();
                }
            }
            row += inc;
            if (row < 0 || row >= size) {
                row -= inc;
                inc = -inc;
                break;
            }
        }
    }
    // ---- choose mask ----
    const maskFn = (m, r, c) => {
        switch (m) {
            case 0: return (r + c) % 2 === 0;
            case 1: return r % 2 === 0;
            case 2: return c % 3 === 0;
            case 3: return (r + c) % 3 === 0;
            case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
            case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
            case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
            default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
        }
    };
    let best = null;
    let bestScore = Infinity;
    for (let m = 0; m < 8; m++) {
        const g = mod.map((r) => r.slice());
        for (let r = 0; r < size; r++)
            for (let c = 0; c < size; c++)
                if (!fn[r][c] && maskFn(m, r, c))
                    g[r][c] = !g[r][c];
        stampFormat(g, size, m);
        stampVersion(g, size, version);
        const s = penalty(g);
        if (s < bestScore) {
            bestScore = s;
            best = g;
        }
    }
    return { size, version, modules: best ?? mod };
}
/** BCH(15,5) format info for EC level L (0b01) + mask, XOR 0x5412. */
function stampFormat(g, size, mask) {
    const data = (0b01 << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++)
        rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    const fmt = ((data << 10) | rem) ^ 0x5412;
    const bit = (i) => ((fmt >> i) & 1) === 1;
    for (let i = 0; i < 15; i++) {
        const b = bit(i);
        // horizontal strip (row 8)
        if (i < 8)
            g[8][size - i - 1] = b;
        else if (i < 9)
            g[8][15 - i] = b;
        else
            g[8][14 - i] = b;
        // vertical strip (col 8)
        if (i < 6)
            g[i][8] = b;
        else if (i < 8)
            g[i + 1][8] = b;
        else
            g[size - 15 + i][8] = b;
    }
}
/** BCH(18,6) version info (only for versions >= 7). */
function stampVersion(g, size, version) {
    if (version < 7)
        return;
    let rem = version;
    for (let i = 0; i < 12; i++)
        rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
    const v = (version << 12) | rem;
    const b = (i) => ((v >> i) & 1) === 1;
    for (let i = 0; i < 18; i++) {
        const r = Math.floor(i / 3), c = (i % 3) + size - 11;
        g[r][c] = b(i);
        g[c][r] = b(i);
    }
}
function penalty(g) {
    const size = g.length;
    let score = 0;
    for (let r = 0; r < size; r++) {
        let run = 1;
        for (let c = 1; c < size; c++) {
            if (g[r][c] === g[r][c - 1]) {
                run++;
                if (run === 5)
                    score += 3;
                else if (run > 5)
                    score += 1;
            }
            else
                run = 1;
        }
    }
    for (let c = 0; c < size; c++) {
        let run = 1;
        for (let r = 1; r < size; r++) {
            if (g[r][c] === g[r - 1][c]) {
                run++;
                if (run === 5)
                    score += 3;
                else if (run > 5)
                    score += 1;
            }
            else
                run = 1;
        }
    }
    for (let r = 0; r < size - 1; r++)
        for (let c = 0; c < size - 1; c++) {
            const v = g[r][c];
            if (g[r][c + 1] === v && g[r + 1][c] === v && g[r + 1][c + 1] === v)
                score += 3;
        }
    const pat = [true, false, true, true, true, false, true, false, false, false, false];
    const patR = [false, false, false, false, true, false, true, true, true, false, true];
    for (let r = 0; r < size; r++)
        for (let c = 0; c <= size - 11; c++) {
            let a = true, bb = true;
            for (let k = 0; k < 11; k++) {
                if (g[r][c + k] !== pat[k])
                    a = false;
                if (g[r][c + k] !== patR[k])
                    bb = false;
            }
            if (a)
                score += 40;
            if (bb)
                score += 40;
        }
    for (let c = 0; c < size; c++)
        for (let r = 0; r <= size - 11; r++) {
            let a = true, bb = true;
            for (let k = 0; k < 11; k++) {
                if (g[r + k][c] !== pat[k])
                    a = false;
                if (g[r + k][c] !== patR[k])
                    bb = false;
            }
            if (a)
                score += 40;
            if (bb)
                score += 40;
        }
    let dark = 0;
    for (const row of g)
        for (const v of row)
            if (v)
                dark++;
    score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
    return score;
}
/** Render a QR matrix as an SVG string (dark modules as black rects). */
export function qrToSVG(qr, px = 4, margin = 4) {
    const n = qr.size;
    const dim = (n + margin * 2) * px;
    let path = '';
    for (let r = 0; r < n; r++)
        for (let c = 0; c < n; c++)
            if (qr.modules[r][c])
                path += `M${(c + margin) * px} ${(r + margin) * px}h${px}v${px}h-${px}z`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${dim}" height="${dim}" viewBox="0 0 ${dim} ${dim}"><rect width="100%" height="100%" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}
//# sourceMappingURL=qr.js.map