'use strict';
// Démultiplexeur du flux UBV temps réel. Enregistrement :
//   0-3 : 0xXX, piste (16 bits), contrôle = XOR des trois premiers octets
//   4   : drapeaux 0x80 début, 0x40 fin, 0x20 image clé, 0x08 horodatage, 0x04 horodatage 64 bits, 0x02 décalage, 0x01 suffixe
//   5   : code d'horloge (1 = fréquence explicite) ; 6-7 : numéro de séquence
//   puis champs optionnels, taille totale (si début sans fin), taille du morceau, données, suffixe ; aligné sur 4 octets.
const TRACKS = { 7: { codec: 'h264', avcc: true }, 1001: { codec: 'h264', avcc: false }, 1003: { codec: 'h265', avcc: true } };
const MAX = 32 << 20;

function toAnnexB(b) { // longueurs 32 bits -> codes de départ 00 00 00 01
  for (let o = 0; o + 4 <= b.length;) {
    const n = b.readUInt32BE(o); if (o + 4 + n > b.length) throw new Error('NAL invalide');
    b.writeUInt32BE(1, o); o += 4 + n;
  }
  return b;
}
function hasParams(b, h265) { // SPS présent => on peut démarrer le décodage ici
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
      if (!b[o] || (b[o] ^ b[o + 1] ^ b[o + 2]) !== b[o + 3]) throw new Error('flux UBV désynchronisé');
      const f = b[o + 4], clk = b[o + 5] & 15, first = f & 0x80, last = f & 0x40;
      let p = 8;
      if (first) { if (clk === 1) p += 4; if (f & 8) { p += f & 4 ? 8 : 4; if (f & 2) p += 4; } if (!last) p += 4; }
      if (b.length - o < p + 4) break;
      const size = b.readUInt32BE(o + p); if (size > MAX) throw new Error('taille UBV invalide');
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
