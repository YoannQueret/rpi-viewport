'use strict';
const A = require('node:assert'), { UbvDemuxer } = require('../lib/ubv'), { mux, avcc, annexb } = require('./mux'), { encode, decode } = require('../lib/ucp4'), { layout } = require('../lib/layout');
const N = (t, n) => { const b = Buffer.alloc(n, 0x55); b[0] = t; return b; };
const key = [N(0x67, 13), N(0x68, 5), N(0x65, 5001)], inter = [N(0x41, 777)];
for (const chunk of [1e9, 1000, 333]) for (const trailer of [false, true]) for (const slice of [1e9, 7, 1400]) {
  const st = { seq: 65534 }, s = Buffer.concat([mux(1000, { seq: 1 }, N(1, 9)), mux(7, st, avcc(key), { chunk, trailer, key: true }), mux(7, st, avcc(inter), { chunk, trailer })]), out = [];
  const d = new UbvDemuxer((c, f, k) => out.push([c, f, k])); for (let o = 0; o < s.length; o += slice) d.push(Buffer.from(s.subarray(o, o + slice)));
  A.equal(out.length, 2); A.deepEqual(out[0][1], annexb(key)); A.equal(out[0][2], true); A.deepEqual(out[1][1], annexb(inter)); A.equal(out[1][2], false); A.equal(d.lost, 0);
}
A.throws(() => new UbvDemuxer(() => {}).push(Buffer.from('a0000000ffffffff', 'hex')));
A.deepEqual(decode(encode({ type: 'request', action: 'x' }, { a: 1 })), [{ header: { type: 'request', action: 'x' }, body: { a: 1 } }]);
for (let n = 1; n <= 16; n++) { const l = layout(n, 1920, 1080); A.equal(l.length, n); l.forEach((a, i) => { A.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= 1920 && a.y + a.h <= 1080, n); l.forEach((b, j) => i < j && A.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${n}: ${i}/${j}`)); }); }
console.log('tests unitaires : OK');
