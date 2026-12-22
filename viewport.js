#!/usr/bin/env node
'use strict';
const fs = require('node:fs'), path = require('node:path'), readline = require('node:readline'), { execFileSync } = require('node:child_process');
const { Pinner } = require('./lib/tls'), { loadIdentity, Device } = require('./lib/device'), { Wall } = require('./lib/wall'), { discovery, adoptServer, ips } = require('./lib/adopt'), { Status } = require('./lib/status');

const log = (...a) => console.log(...a), die = (m) => { console.error('Error:', m); process.exit(1); };
const file = process.env.VIEWPORT_CONFIG || path.join(__dirname, 'config.json');
if (!fs.existsSync(file)) die(`${file} not found (copy config.example.json)`);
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
  if (id.adopted) die(`already adopted. To start over: remove the device in Protect, then delete ${dir}`);
  const host = cfg.console || process.env.PROTECT_CONSOLE || (await ask('Protect console IP address: ')).trim(), hosts = [`${host}:${ports.control}`];
  const username = process.env.PROTECT_USER || (await ask('Local administrator account: ')), password = process.env.PROTECT_PASSWORD || (await ask('Password (not stored): ', true));
  const l = await pinner.json(host, ports.api, 'POST', '/api/auth/login', { body: { username, password, rememberMe: false } });
  if (l.status !== 200) die(`login refused (HTTP ${l.status}). Use a local account without two-factor authentication.`);
  const cookie = l.cookies.map((c) => c.split(';')[0]).join('; ');
  const m = await pinner.json(host, ports.api, 'GET', '/proxy/protect/api/cameras/manage-payload', { cookie });
  const token = m.json && m.json.mgmt && m.json.mgmt.token; if (!token) die(`adoption token not found (HTTP ${m.status}): is the account a Protect administrator?`);
  const dev = new Device({ hosts, id, pinner, token, log });
  const t = setTimeout(() => die('the console sent no configuration within 60 s'), 60000);
  dev.on('refused', (c) => die(`adoption refused (HTTP ${c})`));
  dev.on('do:configure', () => { clearTimeout(t); id.save({ adopted: true, hosts }); log(`Adopted. MAC ${id.mac.match(/../g).join(':')}. Rename it and assign it a Live View in Protect.`); dev.stop(); setTimeout(() => process.exit(0), 300); });
  dev.start();
}
function screen() {
  if (cfg.screen) return { w: cfg.screen[0], h: cfg.screen[1] };
  try { const m = /current (\d+) x (\d+)/.exec(execFileSync('xrandr', ['--current'], { encoding: 'utf8' })); if (m) return { w: +m[1], h: +m[2] }; } catch {}
  die('no display found: run the program under X11 or set "screen": [1920, 1080]');
}
function run() {
  const scr = screen(), status = new Status(cfg);
  const disc = discovery({ id, log, port: ports.discovery });
  let current = null, srv = null;
  const quit = (code) => { status.hide(); disc.stop(); if (srv) srv.stop(); if (current) current(); setTimeout(() => process.exit(code), 300); };
  process.on('SIGTERM', () => quit(0)); process.on('SIGINT', () => quit(0));
  if (id.adopted) { current = display(null, scr, status, quit); return; }
  // Not adopted yet: waiting screen, then start as soon as Protect sends the token
  const wait = (msg) => { const ip = ips().join(', '); if (!id.adopted && !current) status.show(`Viewport waiting for adoption\n\n${msg || 'Open Protect > Devices and click \'Adopt\''}\n\nIP address: ${ip || 'no network'}`); };
  wait(); const refresh = setInterval(() => wait(), 15000); log('waiting for adoption in Protect');
  srv = adoptServer({ id, log, port: ports.adopt, onToken: (token, hosts) => {
    if (current) return; id.save({ hosts });
    const stop = display(token, scr, status, quit, { ok: () => { clearInterval(refresh); srv.stop(); srv = null; log('adopted'); }, ko: (m) => { if (id.adopted) return; log('adoption failed:', m); stop(); current = null; wait(`Adoption failed (${m}). Try again in Protect.`); } });
    current = stop; status.show('Adoption in progress...');
  } });
}
function display(token, scr, status, quit, first) {
  let last = null, refusals = 0, stream = { proto: 'wss', port: 7446 };
  const dev = new Device({ hosts: id.hosts, id, pinner, token, log });
  const wall = new Wall({ cfg, screen: scr, pinner, log, streamUrl: async (camera, channel) => {
    const r = await dev.request('getStreamAlias', { camera, channel, type: 'ubv' });
    if (r.url) return r.url; if (r.alias) return `${stream.proto}://${dev.host}:${stream.port}/${r.alias}?type=ubv`;
    throw new Error('the console provided no stream');
  } });
  if (cfg.debug) dev.on('debug', (a, b) => log('<-', a, JSON.stringify(b).slice(0, 4000)));
  const late = first && setTimeout(() => first.ko('no response from the console'), 60000);
  dev.on('do:configure', (c) => { if (!id.adopted) { id.save({ adopted: true }); clearTimeout(late); if (first) first.ok(); }
    last = { ...last, ...c }; if (c.streamPort) stream.port = c.streamPort; if (c.streamProtocol) stream.proto = c.streamProtocol; wall.configure(last);
    if (wall.tiles.some((t) => t.tile)) setTimeout(() => status.hide(), 1500); else status.show('Viewport adopted\n\nAssign it a Live View in Protect > Devices'); });
  dev.on('do:setPreferences', (p) => { if ('centerCropEnabled' in p && wall.crop !== !!p.centerCropEnabled) { wall.crop = !!p.centerCropEnabled; if (last) wall.configure(last); } });
  dev.on('refused', (c) => { if (!id.adopted && first) { clearTimeout(late); return first.ko(`HTTP ${c}`); }
    // Removed from Protect while the Pi was off: after about ten minutes of refusals, go back to waiting
    if ((c === 401 || c === 403) && ++refusals >= 20) { log('refused for good: back to waiting for adoption'); id.save({ adopted: false }); quit(75); } });
  dev.on('online', () => { refusals = 0; });
  dev.on('do:reboot', () => { log('reboot requested by Protect'); quit(75); });
  dev.on('do:factoryReset', () => { log('removed from Protect: back to waiting for adoption'); id.save({ adopted: false }); quit(75); });
  dev.start();
  return () => { clearTimeout(late); wall.stop(); dev.stop(); };
}
const cmd = process.argv[2];
if (cmd === 'adopt') adopt().catch((e) => die(e.message)); else if (cmd === 'run') run(); else die('usage: node viewport.js adopt | run');
