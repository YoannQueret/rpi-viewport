'use strict';
// Demultiplexer for the real-time UBV stream. Record:
//   0-3 : 0xXX, track (16 bits), check = XOR of the first three bytes
//   4   : flags 0x80 first, 0x40 last, 0x20 keyframe, 0x08 timestamp, 0x04 64-bit timestamp, 0x02 offset, 0x01 trailer
//   5   : clock code (1 = explicit rate); 6-7 : sequence number
//   then optional fields, total size (if first without last), chunk size, data, trailer; aligned on 4 bytes.
const TRACKS = { 7: { codec: 'h264', avcc: true }, 1001: { codec: 'h264', avcc: false }, 1003: { codec: 'h265', avcc: true } };
const MAX = 32 << 20;

function toAnnexB(b) { // 32-bit lengths -> 00 00 00 01 start codes
  for (let o = 0; o + 4 <= b.length;) {
    const n = b.readUInt32BE(o); if (o + 4 + n > b.length) throw new Error('invalid NAL');
    b.writeUInt32BE(1, o); o += 4 + n;
  }
  return b;
}
function hasParams(b, h265) { // SPS present => decoding can start here
  for (let i = b.indexOf('00000001', 0, 'hex'); i >= 0 && i + 4 < b.length; i = b.indexOf('00000001', i + 4, 'hex')) {
    const t = h265 ? (b[i + 4] >> 1) & 63 : b[i + 4] & 31;
    if (t === (h265 ? 33 : 7)) return true;
    if (h265 ? t < 32 : t === 1 || t === 5) return false;
  }
  return false;
}
class UbvDemuxer {
  constructor(onVideo) { this.onVideo = onVideo; this.buf = Buffer.alloc(0); this.tr = new Map(); this.lost = 0; }
  push(chunk) {
    let b = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk, o = 0;
    while (b.length - o >= 8) {
      if (!b[o] || (b[o] ^ b[o + 1] ^ b[o + 2]) !== b[o + 3]) throw new Error('UBV stream out of sync');
      const f = b[o + 4], clk = b[o + 5] & 15, first = f & 0x80, last = f & 0x40;
      let p = 8;
      if (first) { if (clk === 1) p += 4; if (f & 8) { p += f & 4 ? 8 : 4; if (f & 2) p += 4; } if (!last) p += 4; }
      if (b.length - o < p + 4) break;
      const size = b.readUInt32BE(o + p); if (size > MAX) throw new Error('invalid UBV size');
      const total = p + 4 + size + ((4 - (size & 3)) & 3) + (f & 1 ? 4 : 0);
      if (b.length - o < total) break;
      this._rec(b.readUInt16BE(o + 1), b.readUInt16BE(o + 6), first, last, b.subarray(o + p + 4, o + p + 4 + size));
      o += total;
    }
    this.buf = Buffer.from(b.subarray(o));
  }
  _rec(id, seq, first, last, data) {
    const k = TRACKS[id]; if (!k) return;
    let t = this.tr.get(id); if (!t) this.tr.set(id, (t = { seq: -1, parts: null }));
    if (t.seq >= 0 && seq !== ((t.seq + 1) & 0xffff)) { this.lost++; t.parts = null; }
    t.seq = seq;
    if (first) t.parts = []; if (!t.parts) return;
    t.parts.push(data); if (!last) return;
    let frame = Buffer.concat(t.parts); t.parts = null;
    if (k.avcc) frame = toAnnexB(frame);
    if (frame.length) this.onVideo(k.codec, frame, hasParams(frame, k.codec === 'h265'));
  }
}
module.exports = { UbvDemuxer };
