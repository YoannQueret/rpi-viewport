'use strict';
// Identité du faux Viewport + connexion de contrôle UCP4 (wss://console:7442/viewer/1.0/ws).
const { EventEmitter } = require('node:events'), { execFileSync } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), os = require('node:os'), WebSocket = require('ws');
const { encode, decode } = require('./ucp4'), { PRODUCT_GUID } = require('./adopt');
const TYPE = 'UP Viewport', VERSION = '1.4.39';

function loadIdentity(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = path.join(dir, 'device.json'), key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem');
  if (!fs.existsSync(f)) {
    // MAC de la carte Ethernet ; à défaut, une adresse administrée localement
    const n = Object.entries(os.networkInterfaces()).filter(([k]) => /^(eth|en)/.test(k)).flatMap(([, a]) => a).find((a) => a.mac && a.mac !== '00:00:00:00:00:00');
    const m = n ? Buffer.from(n.mac.replace(/:/g, ''), 'hex') : crypto.randomBytes(6); if (!n) m[0] = (m[0] & 0xfe) | 2;
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '3650', '-subj', '/CN=camera.ubnt.dev', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    fs.chmodSync(key, 0o600);
    fs.writeFileSync(f, JSON.stringify({ mac: m.toString('hex').toUpperCase(), guid: crypto.randomUUID(), adopted: false }), { mode: 0o600 });
  }
  const d = JSON.parse(fs.readFileSync(f, 'utf8')), c = fs.readFileSync(cert, 'utf8');
  return { ...d, key: fs.readFileSync(key, 'utf8'), cert: c, fingerprint: new crypto.X509Certificate(c).fingerprint256,
    save(p) { Object.assign(d, p); Object.assign(this, p); fs.writeFileSync(f, JSON.stringify(d), { mode: 0o600 }); } };
}

class Device extends EventEmitter {
  constructor({ hosts, id, pinner, token = null, log }) { super(); Object.assign(this, { hosts, id, pinner, token, log }); this.pending = new Map(); this.tries = 0; this.prefs = {}; this.stopped = false; }
  async start() {
    if (this.stopped) return;
    const [h, p] = this.hosts[this.tries % this.hosts.length].split(':'); this.host = h; this.port = Number(p) || 7442; // essaie chaque adresse à tour de rôle
    try {
      const socket = await this.pinner.connect(this.host, this.port, { key: this.id.key, cert: this.id.cert });
      const headers = { 'sec-websocket-protocol': 'ucp4', 'x-ident': this.id.mac, 'x-type': TYPE, 'x-mode': '0', 'x-fingerprint': this.id.fingerprint, 'x-version': VERSION,
        'x-guid': PRODUCT_GUID, 'x-device-id': this.id.guid, 'x-ip': (socket.localAddress || '').replace('::ffff:', ''), 'x-adopted': 'true', ...(this.token && { 'x-token': this.token }) };
      const ws = (this.ws = new WebSocket(`wss://${this.host}:${this.port}/viewer/1.0/ws`, [], { headers, createConnection: () => socket, perMessageDeflate: false, handshakeTimeout: 10000 }));
      ws.on('open', () => { this.tries = 0; this.token = null; this._alive(); this.hb = setInterval(() => ws.ping(), 15000); this.log('contrôle : connecté'); this.emit('online'); });
      ws.on('ping', () => this._alive()); ws.on('pong', () => this._alive());
      ws.on('message', (d) => { this._alive(); try { for (const m of decode(d)) this._msg(m); } catch (e) { this.log('message ignoré :', e.message); } });
      ws.on('unexpected-response', (_q, r) => { this.lastStatus = r.statusCode; this.emit('refused', r.statusCode); this.log(`contrôle : refusé par la console (HTTP ${r.statusCode})`); ws.terminate(); });
      ws.on('error', (e) => this.log('contrôle :', e.message));
      ws.on('close', () => this._closed());
    } catch (e) { this.log('contrôle :', e.message); this._closed(); }
  }
  _alive() { clearTimeout(this.wd); this.wd = setTimeout(() => this.ws && this.ws.terminate(), 45000); }
  _closed() {
    clearInterval(this.hb); clearTimeout(this.wd);
    for (const p of this.pending.values()) { clearTimeout(p.t); p.ko(new Error('connexion de contrôle perdue')); } this.pending.clear();
    if (this.stopped) return;
    const d = Math.min(30000, 1000 * 2 ** this.tries++); this.log(`contrôle : nouvel essai dans ${d / 1000} s`); this.rt = setTimeout(() => this.start(), d);
  }
  stop() { this.stopped = true; clearTimeout(this.rt); clearTimeout(this.wd); if (this.ws) this.ws.close(); }
  request(action, body = {}) {
    return new Promise((ok, ko) => {
      if (!this.ws || this.ws.readyState !== 1) return ko(new Error('console non connectée'));
      const id = crypto.randomUUID(), t = setTimeout(() => { this.pending.delete(id); ko(new Error(`${action} : pas de réponse`)); }, 10000);
      this.pending.set(id, { ok, ko, t }); this.ws.send(encode({ type: 'request', id, timestamp: Date.now(), action }, body));
    });
  }
  _msg({ header: h, body: b }) {
    if (h.type === 'response') {
      const p = this.pending.get(h.id); if (!p) return; this.pending.delete(h.id); clearTimeout(p.t);
      return h.errorCode || h.error ? p.ko(new Error(h.error || `erreur ${h.errorCode}`)) : p.ok(b);
    }
    if (h.type !== 'request') return;
    this.emit('debug', h.action, b);
    let out = {}, err = '';
    switch (h.action) {
      case 'getInfo': out = { mac: this.id.mac, type: TYPE, version: VERSION, sw_version: VERSION, uptime: Math.floor(os.uptime()), network: { linkSpeedMbps: 1000 } }; break;
      case 'networkStatus': out = { linkSpeedMbps: 1000 }; break;
      case 'configure': case 'reboot': case 'factoryReset': case 'enableUpdatesChannel': case 'changeUserPassword': case 'setVolume': break;
      case 'setPreferences': Object.assign(this.prefs, b); // réponse = préférences courantes
      case 'getPreferences': out = { enableAnalytics: false, enablePlaybackStats: false, centerCropEnabled: false, ...this.prefs }; break;
      default: err = `${h.action} : non pris en charge`; // updateFirmware, updateSoftware, getSupportInfo...
    }
    if (err) this.log('demande refusée :', err);
    this.ws.send(encode({ type: 'response', id: h.id, timestamp: Date.now(), action: h.action, error: err, errorCode: err ? 1 : 0 }, out));
    if (!err) this.emit(`do:${h.action}`, b);
  }
}
module.exports = { loadIdentity, Device };
