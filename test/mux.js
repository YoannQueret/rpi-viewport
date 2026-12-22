'use strict';
// Minimal UBV multiplexer for the tests (the inverse of lib/ubv.js).
function rec(id, seq, f, clk, fields, data) {
  const h = Buffer.alloc(8); h[0] = 0xa0; h.writeUInt16BE(id, 1); h[3] = h[0] ^ h[1] ^ h[2]; h[4] = f; h[5] = clk; h.writeUInt16BE(seq & 0xffff, 6);
  const n = Buffer.alloc(4); n.writeUInt32BE(data.length);
  return Buffer.concat([h, ...fields, n, data, Buffer.alloc((4 - (data.length & 3)) & 3), Buffer.alloc(f & 1 ? 4 : 0)]);
}
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return b; };
function mux(id, st, frame, { chunk = 1e9, key = false, ts = 0, trailer = false } = {}) {
  const parts = []; for (let o = 0; o < frame.length; o += chunk) parts.push(frame.subarray(o, o + chunk));
  return Buffer.concat(parts.map((d, i) => { const first = i === 0, last = i === parts.length - 1; let f = (first ? 0x80 : 0) | (last ? 0x40 : 0) | (trailer ? 1 : 0); const x = [];
    if (first) { f |= 8 | (key ? 0x20 : 0); x.push(u32(ts)); if (!last) x.push(u32(frame.length)); }
    return rec(id, st.seq++, f, 12, x, d); }));
}
function nals(b) { const p = []; for (let i = 0; i + 3 < b.length; i++) if (!b[i] && !b[i + 1] && b[i + 2] === 1) { p.push(i + 3); i += 2; } return p.map((s, i) => { let e = i + 1 < p.length ? p[i + 1] - 3 : b.length; while (e > s && !b[e - 1]) e--; return b.subarray(s, e); }); }
const avcc = (l) => Buffer.concat(l.flatMap((n) => [u32(n.length), n]));
const annexb = (l) => Buffer.concat(l.flatMap((n) => [u32(1), n]));
module.exports = { mux, nals, avcc, annexb };
