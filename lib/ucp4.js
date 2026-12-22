'use strict';
// UCP4 frames: [type 1B][format 1B][compressed 1B][reserved 1B][length 4B BE][content]
// One message = a HEADER part (1) then a BODY part (2), in JSON (format 1).
const zlib = require('node:zlib');
const part = (type, obj) => { const c = Buffer.from(JSON.stringify(obj)), h = Buffer.alloc(8); h[0] = type; h[1] = 1; h.writeUInt32BE(c.length, 4); return Buffer.concat([h, c]); };
const encode = (header, body = {}) => Buffer.concat([part(1, header), part(2, body)]);
function decode(buf) {
  const parts = [];
  for (let o = 0; o < buf.length;) {
    if (o + 8 > buf.length) throw new Error('truncated UCP4 frame');
    const n = buf.readUInt32BE(o + 4), end = o + 8 + n;
    if (end > buf.length) throw new Error('truncated UCP4 frame');
    let c = buf.subarray(o + 8, end); if (buf[o + 2]) c = zlib.inflateSync(c);
    parts.push(c); o = end;
  }
  const js = (b) => { try { return JSON.parse(b.toString('utf8')); } catch { return {}; } };
  const out = [];
  for (let i = 0; i < parts.length; i += 2) out.push({ header: js(parts[i]), body: parts[i + 1] && parts[i + 1].length ? js(parts[i + 1]) : {} });
  return out;
}
module.exports = { encode, decode };
