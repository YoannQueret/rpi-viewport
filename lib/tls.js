'use strict';
// TLS connections with certificate pinning on first contact (the console has a self-signed certificate).
const tls = require('node:tls'), https = require('node:https'), fs = require('node:fs'), path = require('node:path');

class Pinner {
  constructor(dir) { this.file = path.join(dir, 'pins.json'); this.pins = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {}; }
  // Returns an already-verified socket: nothing is sent before the fingerprint is checked.
  connect(host, port, extra = {}) {
    return new Promise((ok, ko) => {
      const s = tls.connect({ host, port, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'], ...extra });
      const t = setTimeout(() => s.destroy(new Error(`timed out reaching ${host}:${port}`)), 8000);
      s.once('error', (e) => { clearTimeout(t); ko(e); });
      s.once('secureConnect', () => {
        clearTimeout(t);
        const fp = s.getPeerCertificate().fingerprint256, k = `${host}:${port}`;
        if (!fp) { s.destroy(); return ko(new Error(`${k}: no certificate`)); }
        if (this.pins[k] && this.pins[k] !== fp) {
          s.destroy();
          return ko(new Error(`${k}: the certificate changed. If that is expected (console replaced or certificate renewed), delete ${this.file}`));
        }
        if (!this.pins[k]) { this.pins[k] = fp; fs.writeFileSync(this.file, JSON.stringify(this.pins, null, 2), { mode: 0o600 }); }
        s.removeAllListeners('error'); s.on('error', () => {});
        ok(s);
      });
    });
  }
  async json(host, port, method, p, { body, cookie } = {}) {
    const socket = await this.connect(host, port);
    return new Promise((ok, ko) => {
      const data = body ? JSON.stringify(body) : null;
      const headers = { host, connection: 'close', ...(data && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }), ...(cookie && { cookie }) };
      const r = https.request({ method, path: p, headers, createConnection: () => socket }, (res) => {
        let b = ''; res.setEncoding('utf8'); res.on('data', (c) => (b += c)); res.on('error', ko);
        res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch {} ok({ status: res.statusCode, json: j, cookies: res.headers['set-cookie'] || [] }); });
      });
      r.setTimeout(10000, () => r.destroy(new Error('no response from the console')));
      r.on('error', ko); r.end(data);
    });
  }
}
module.exports = { Pinner };
