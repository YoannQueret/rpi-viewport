#!/usr/bin/env node
'use strict';
const fs = require('node:fs'), path = require('node:path'), readline = require('node:readline'), { execFileSync } = require('node:child_process');
const { Pinner } = require('./lib/tls'), { loadIdentity, Device } = require('./lib/device'), { Wall } = require('./lib/wall'), { discovery, adoptServer, ips } = require('./lib/adopt'), { Status } = require('./lib/status');

const log = (...a) => console.log(...a), die = (m) => { console.error('Erreur :', m); process.exit(1); };
const file = process.env.VIEWPORT_CONFIG || path.join(__dirname, 'config.json');
if (!fs.existsSync(file)) die(`${file} introuvable (copiez config.example.json)`);
const cfg = JSON.parse(fs.readFileSync(file, 'utf8')), ports = { api: 443, control: 7442, discovery: 10001, adopt: 8080, ...cfg.ports };
const dir = path.resolve(path.dirname(file), cfg.stateDir || 'state'), id = loadIdentity(dir), pinner = new Pinner(dir);

function ask(q, hidden) {
  return new Promise((ok) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
    if (hidden && process.stdin.isTTY) { let shown = false; rl._writeToOutput = (s) => { if (!shown) { process.stdout.write(q); shown = true; } else if (/[\r\n]/.test(s)) process.stdout.write('\n'); }; }
    rl.question(q, (a) => { rl.close(); ok(a); });
  });
}
async function adopt() {
  if (id.adopted) die(`déjà adopté. Pour recommencer : retirez l'appareil dans Protect puis supprimez ${dir}`);
  const host = cfg.console || process.env.PROTECT_CONSOLE || (await ask('Adresse IP de la console Protect : ')).trim(), hosts = [`${host}:${ports.control}`];
  const username = process.env.PROTECT_USER || (await ask('Compte administrateur local : ')), password = process.env.PROTECT_PASSWORD || (await ask('Mot de passe (non conservé) : ', true));
  const l = await pinner.json(host, ports.api, 'POST', '/api/auth/login', { body: { username, password, rememberMe: false } });
  if (l.status !== 200) die(`connexion refusée (HTTP ${l.status}). Utilisez un compte local sans double authentification.`);
  const cookie = l.cookies.map((c) => c.split(';')[0]).join('; ');
  const m = await pinner.json(host, ports.api, 'GET', '/proxy/protect/api/cameras/manage-payload', { cookie });
  const token = m.json && m.json.mgmt && m.json.mgmt.token; if (!token) die(`jeton d'adoption introuvable (HTTP ${m.status}) : le compte est-il administrateur de Protect ?`);
  const dev = new Device({ hosts, id, pinner, token, log });
  const t = setTimeout(() => die('la console n\'a pas envoyé de configuration en 60 s'), 60000);
  dev.on('refused', (c) => die(`adoption refusée (HTTP ${c})`));
  dev.on('do:configure', () => { clearTimeout(t); id.save({ adopted: true, hosts }); log(`Adopté. MAC ${id.mac.match(/../g).join(':')}. Renommez-le et assignez-lui une Live View dans Protect.`); dev.stop(); setTimeout(() => process.exit(0), 300); });
  dev.start();
}
function screen() {
  if (cfg.screen) return { w: cfg.screen[0], h: cfg.screen[1] };
  try { const m = /current (\d+) x (\d+)/.exec(execFileSync('xrandr', ['--current'], { encoding: 'utf8' })); if (m) return { w: +m[1], h: +m[2] }; } catch {}
  die('écran introuvable : lancez le programme sous X11 ou renseignez "screen": [1920, 1080]');
}
function run() {
  const scr = screen(), status = new Status(cfg);
  const disc = discovery({ id, log, port: ports.discovery });
  let current = null, srv = null;
  const quit = (code) => { status.hide(); disc.stop(); if (srv) srv.stop(); if (current) current(); setTimeout(() => process.exit(code), 300); };
  process.on('SIGTERM', () => quit(0)); process.on('SIGINT', () => quit(0));
  if (id.adopted) { current = display(null, scr, status, quit); return; }
  // Pas encore adopté : écran d'attente, puis démarrage dès que Protect envoie le jeton
  const wait = (msg) => { const ip = ips().join(', '); if (!id.adopted && !current) status.show(`Viewport en attente d'adoption\n\n${msg || 'Ouvrez Protect > Devices et cliquez sur « Adopt »'}\n\nAdresse IP : ${ip || 'pas de réseau'}`); };
  wait(); const refresh = setInterval(() => wait(), 15000); log('en attente d\'adoption dans Protect');
  srv = adoptServer({ id, log, port: ports.adopt, onToken: (token, hosts) => {
    if (current) return; id.save({ hosts });
    const stop = display(token, scr, status, quit, { ok: () => { clearInterval(refresh); srv.stop(); srv = null; log('adopté'); }, ko: (m) => { if (id.adopted) return; log('adoption échouée :', m); stop(); current = null; wait(`Échec de l'adoption (${m}). Réessayez dans Protect.`); } });
    current = stop; status.show('Adoption en cours...');
  } });
}
function display(token, scr, status, quit, first) {
  let last = null, refusals = 0, stream = { proto: 'wss', port: 7446 };
  const dev = new Device({ hosts: id.hosts, id, pinner, token, log });
  const wall = new Wall({ cfg, screen: scr, pinner, log, streamUrl: async (camera, channel) => {
    const r = await dev.request('getStreamAlias', { camera, channel, type: 'ubv' });
    if (r.url) return r.url; if (r.alias) return `${stream.proto}://${dev.host}:${stream.port}/${r.alias}?type=ubv`;
    throw new Error('la console n\'a pas fourni de flux');
  } });
  if (cfg.debug) dev.on('debug', (a, b) => log('<-', a, JSON.stringify(b).slice(0, 4000)));
  const late = first && setTimeout(() => first.ko('pas de réponse de la console'), 60000);
  dev.on('do:configure', (c) => { if (!id.adopted) { id.save({ adopted: true }); clearTimeout(late); if (first) first.ok(); }
    last = { ...last, ...c }; if (c.streamPort) stream.port = c.streamPort; if (c.streamProtocol) stream.proto = c.streamProtocol; wall.configure(last);
    if (wall.tiles.some((t) => t.tile)) setTimeout(() => status.hide(), 1500); else status.show('Viewport adopté\n\nAssignez-lui une Live View dans Protect > Devices'); });
  dev.on('do:setPreferences', (p) => { if ('centerCropEnabled' in p && wall.crop !== !!p.centerCropEnabled) { wall.crop = !!p.centerCropEnabled; if (last) wall.configure(last); } });
  dev.on('refused', (c) => { if (!id.adopted && first) { clearTimeout(late); return first.ko(`HTTP ${c}`); }
    // Supprimé de Protect pendant que le Pi était éteint : après une dizaine de minutes de refus, on se remet en attente
    if ((c === 401 || c === 403) && ++refusals >= 20) { log('refusé durablement : retour en attente d\'adoption'); id.save({ adopted: false }); quit(75); } });
  dev.on('online', () => { refusals = 0; });
  dev.on('do:reboot', () => { log('redémarrage demandé par Protect'); quit(75); });
  dev.on('do:factoryReset', () => { log('retiré de Protect : retour en attente d\'adoption'); id.save({ adopted: false }); quit(75); });
  dev.start();
  return () => { clearTimeout(late); wall.stop(); dev.stop(); };
}
const cmd = process.argv[2];
if (cmd === 'adopt') adopt().catch((e) => die(e.message)); else if (cmd === 'run') run(); else die('usage : node viewport.js adopt | run');
