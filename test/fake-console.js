'use strict';
// Fausse console Protect pour essayer le client sans matériel. Usage : node test/fake-console.js <dossier>
const https = require('node:https'), fs = require('node:fs'), path = require('node:path'), { execFileSync } = require('node:child_process'), { WebSocketServer } = require('ws');
const { encode, decode } = require('../lib/ucp4'), { mux, nals, avcc } = require('./mux');
const D = process.argv[2], N = +process.argv[3] || 6; fs.mkdirSync(D, { recursive: true });
const P = (f) => path.join(D, f), sh = (c, a) => execFileSync(c, a, { stdio: 'ignore' });
if (!fs.existsSync(P('c.pem'))) sh('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/CN=fake', '-keyout', P('k.pem'), '-out', P('c.pem')]);
const T = { key: fs.readFileSync(P('k.pem')), cert: fs.readFileSync(P('c.pem')) };
const src = ['testsrc2', 'smptebars', 'testsrc', 'mandelbrot'], clips = [];
for (let i = 0; i < 4; i++) { const h5 = i % 2, f = P(`v${i}.${h5 ? 'hevc' : 'h264'}`);
  if (!fs.existsSync(f)) sh('ffmpeg', ['-y', '-f', 'lavfi', '-i', `${src[i]}=size=640x360:rate=15`, '-t', '4', '-pix_fmt', 'yuv420p', ...(h5 ? ['-c:v', 'libx265', '-x265-params', 'keyint=30:bframes=0:repeat-headers=1:slices=1:frame-threads=1:log-level=none'] : ['-c:v', 'libx264', '-tune', 'zerolatency', '-x264-params', 'keyint=30:repeat-headers=1:sliced-threads=0:slices=1']), f]);
  const fr = []; let cur = []; for (const n of nals(fs.readFileSync(f))) { cur.push(n); const t = h5 ? (n[0] >> 1) & 63 : n[0] & 31; if (h5 ? t < 32 : t === 1 || t === 5) { fr.push(cur); cur = []; } }
  clips.push({ h5, fr }); }
const server = (o, port, h) => { const s = https.createServer({ ...T, ...o }, h); s.listen(port, '127.0.0.1'); return s; };
server({}, 9443, (q, r) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => {
  if (q.url === '/api/auth/login') { const j = JSON.parse(b); if (j.password !== 'bon') return r.writeHead(401).end('{}'); return r.writeHead(200, { 'set-cookie': 'TOKEN=abc; Path=/' }).end('{}'); }
  if (q.url.endsWith('/manage-payload') && q.headers.cookie === 'TOKEN=abc') return r.end(JSON.stringify({ mgmt: { token: 'jeton' } })); r.writeHead(404).end(); }); });
const K = P('known.json'), known = new Set(fs.existsSync(K) ? JSON.parse(fs.readFileSync(K)) : []), alias = new Map(), cameras = Array.from({ length: N }, (_, i) => ({ id: `cam${i}`, name: `Camera ${i}`, channels: [{ id: 0, enabled: true, width: 3840, height: 2160 }, { id: 1, enabled: true, width: 1280, height: 720 }, { id: 2, enabled: true, width: 640, height: 360 }] }));
const c = server({ requestCert: true, rejectUnauthorized: false }, 9442), wc = new WebSocketServer({ noServer: true });
c.on('upgrade', (q, s, h) => { const fp = q.socket.getPeerCertificate().fingerprint256, x = q.headers;
  const good = q.url === '/viewer/1.0/ws' && x['sec-websocket-protocol'] === 'ucp4' && x['x-type'] === 'UP Viewport' && fp && fp === x['x-fingerprint'] && (x['x-token'] === 'jeton' || known.has(fp));
  if (!good) return s.end('HTTP/1.1 403 Forbidden\r\n\r\n'); known.add(fp); fs.writeFileSync(K, JSON.stringify([...known])); delete q.headers['sec-websocket-protocol'];
  wc.handleUpgrade(q, s, h, (ws) => { let n = 0; const ask = (action, body) => ws.send(encode({ type: 'request', id: `s${n++}`, timestamp: Date.now(), action }, body));
    ask('getInfo'); ask('updateFirmware', { uri: 'https://x' });
    ask('configure', { cameras, streamPort: 9446, streamProtocol: 'wss', name: 'V', liveview: { id: 'lv', slots: cameras.map((k, i) => ({ cameras: i === N - 1 ? [k.id, 'cam0'] : [k.id], cycleMode: 'time', cycleInterval: 5 })) } });
    ws.on('message', (d) => { for (const m of decode(d)) { console.log('client ->', JSON.stringify(m)); if (m.header.action === 'getStreamAlias' && m.header.type === 'request') { const a = Math.random().toString(36).slice(2); alias.set(a, m.body); ws.send(encode({ type: 'response', id: m.header.id, error: '', errorCode: 0 }, { alias: a })); } } }); }); });
const v = server({}, 9446), wv = new WebSocketServer({ noServer: true });
v.on('upgrade', (q, s, h) => { const a = alias.get(q.url.slice(1).split('?')[0]); if (!a || !q.url.endsWith('?type=ubv')) return s.end('HTTP/1.1 404 x\r\n\r\n');
  wv.handleUpgrade(q, s, h, (ws) => { const k = clips[+a.camera.slice(3) % 4], st = { seq: 65500 }; let i = 7; // commence hors image clé
    const t = setInterval(() => { const f = k.fr[i % k.fr.length]; ws.send(mux(k.h5 ? 1003 : 7, st, avcc(f), { chunk: 1300, key: f.length > 1, ts: i * 6000 })); i++; }, 66); ws.on('close', () => clearInterval(t)); }); });
// CLIC=1 : découvre le Viewport puis simule un clic sur « Adopt », comme le fait Protect
if (process.env.CLIC) { const g = require('node:dgram').createSocket('udp4'); let done = false;
  const post = (pw, cb) => { const b = JSON.stringify({ username: 'ubnt', password: pw, hosts: ['127.0.0.1:9442'], token: 'jeton', protocol: 'wss', nvr: 'X', consoleId: 'c' }); const r = https.request({ host: '127.0.0.1', port: 8080, path: '/api/adopt', method: 'POST', rejectUnauthorized: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(b) } }, (x) => { let t = ''; x.on('data', (c) => (t += c)); x.on('end', () => cb(x.statusCode, t)); }); r.on('error', (e) => cb(0, e.message)); r.end(b); };
  g.on('message', (m) => { if (done) return; done = true; const f = {}; for (let o = 4; o < m.length;) { const n = m.readUInt16BE(o + 1); f[m[o]] = m.subarray(o + 3, o + 3 + n); o += 3 + n; }
    console.log('découvert :', f[11].toString(), f[1].toString('hex'), 'à adopter =', f[23].readUInt32BE(0), 'longueur ok =', m.readUInt16BE(2) === m.length - 4, 'guid', f[43].toString('hex'));
    post('mauvais', (c) => console.log('mauvais identifiants ->', c)); setTimeout(() => post('ubnt', (c, t) => console.log('clic Adopt ->', c, t)), +process.env.CLIC * 1000); });
  setInterval(() => g.send(Buffer.from([1, 0, 0, 0]), 10001, '127.0.0.1'), 1000); }
console.log('fausse console prête');
