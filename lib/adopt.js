'use strict';
// Adoption depuis Protect, comme un vrai Viewport :
//  1. la console cherche les appareils (UDP 10001) et on répond qui on est ;
//  2. au clic sur « Adopter », elle envoie un jeton sur https://<appareil>:8080/api/adopt.
const dgram = require('node:dgram'), https = require('node:https'), os = require('node:os');
const VERSION = '1.4.39', PRODUCT_GUID = '1385fe74-06ad-496f-933e-c1785e3d7947', GROUP = '233.89.188.1';
const tlv = (t, v) => { v = Buffer.isBuffer(v) ? v : Buffer.from(v); const h = Buffer.alloc(3); h[0] = t; h.writeUInt16BE(v.length, 1); return Buffer.concat([h, v]); };
const isPrivate = (ip) => /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

function announce(id, ip, adopted) {
  const mac = Buffer.from(id.mac, 'hex'), up = Buffer.alloc(4), def = Buffer.from([0, 0, 0, adopted ? 0 : 1]); up.writeUInt32BE(Math.floor(os.uptime()));
  const body = Buffer.concat([tlv(1, mac), tlv(2, Buffer.concat([mac, Buffer.from(ip.split('.').map(Number))])), tlv(3, `UPV.qcs605.v${VERSION}.0.0cc4dfa22.261130.1221`), tlv(10, up),
    tlv(11, 'UP Viewport'), tlv(12, 'UP Viewport'), tlv(23, def), tlv(44, Buffer.from([3])), tlv(16, Buffer.from([128, 233])), tlv(15, Buffer.from([0, 1, 31, 144])), tlv(32, id.guid), tlv(43, Buffer.from(PRODUCT_GUID.replace(/-/g, ''), 'hex'))]);
  const h = Buffer.alloc(4); h[0] = 1; h.writeUInt16BE(body.length, 2); return Buffer.concat([h, body]);
}
// Adresse locale qui sert à joindre une machine (n'émet aucun paquet).
const localIp = (host) => new Promise((ok) => { const s = dgram.createSocket('udp4'); s.on('error', () => { s.close(); ok(null); }); s.connect(9, host, () => { const a = s.address().address; s.close(); ok(a); }); });

const ips = () => Object.values(os.networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address).sort();

// Répond aux recherches de la console, avant et après l'adoption.
function discovery({ id, log, port = 10001 }) {
  let stopped = false, sock = null, joined = '';
  const join = () => { const l = ips(); if (!sock || l.join() === joined) return; joined = l.join(); for (const i of l) try { sock.addMembership(GROUP, i); } catch {} };
  const open = () => {
    const s = (sock = dgram.createSocket({ type: 'udp4', reuseAddr: true })); joined = '';
    s.on('message', async (m, r) => { if (m.length !== 4 || m.readUInt32BE(0) !== 0x01000000 || !isPrivate(r.address)) return; const ip = await localIp(r.address); if (ip && !stopped) s.send(announce(id, ip, id.adopted), r.port, r.address, () => {}); });
    s.on('error', (e) => { log('annonce réseau :', e.message); try { s.close(); } catch {} sock = null; if (!stopped) setTimeout(open, 5000); });
    s.bind(port, () => { try { s.setBroadcast(true); } catch {} join(); });
  };
  open(); const t = setInterval(join, 5000); // suit les changements d'adresse
  return { stop() { stopped = true; clearInterval(t); if (sock) sock.close(); } };
}
// Attend le jeton. onToken n'est appelé qu'avec les identifiants d'usine, et seulement tant que l'appareil n'est pas adopté.
function adoptServer({ id, log, onToken, port = 8080 }) {
  const srv = https.createServer({ key: id.key, cert: id.cert, minVersion: 'TLSv1.2' }, (q, r) => {
    const end = (c, m) => r.writeHead(c, { 'content-type': 'text/plain', connection: 'close' }).end(m), ip = (q.socket.remoteAddress || '').replace('::ffff:', '');
    if (!isPrivate(ip)) return end(403, '');
    let b = ''; q.on('data', (c) => { b += c; if (b.length > 65536) q.destroy(); });
    q.on('end', () => {
      let j; try { j = JSON.parse(b || '{}'); } catch { return end(400, 'JSON invalide'); }
      if (!['ui', 'ubnt'].includes(j.username) || j.password !== j.username) return end(401, '');
      const u = q.url.split('?')[0];
      if (u === '/api/login') return end(200, '');
      if (u === '/api/info') return end(200, JSON.stringify({ mac: id.mac, type: 'UP Viewport', version: VERSION, sw_version: VERSION, uptime: Math.floor(os.uptime()) }));
      if (u !== '/api/adopt') return end(404, 'Not Found');
      if (typeof j.token !== 'string' || !j.token) return end(400, 'token manquant');
      // La console donne ses adresses (« ip:port ») ; celle d'où vient la demande passe en premier.
      const hosts = (Array.isArray(j.hosts) ? j.hosts : []).map(String).filter((h) => /^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(h)).slice(0, 8);
      if (!hosts.length) return end(400, 'hosts manquant');
      hosts.sort((a, b) => (b.split(':')[0] === ip) - (a.split(':')[0] === ip));
      log(`adoption demandée par ${ip}`); end(200, 'Success'); onToken(j.token, hosts);
    });
  });
  srv.on('error', (e) => { log('serveur d\'adoption :', e.message); setTimeout(() => srv.listen(port), 5000); });
  srv.on('tlsClientError', () => {}); srv.listen(port);
  return { stop() { srv.close(); if (srv.closeAllConnections) srv.closeAllConnections(); } };
}
module.exports = { discovery, adoptServer, announce, ips, PRODUCT_GUID };
