'use strict';
// Video wall: one mpv window per slot, fed by its own UBV stream.
const { spawn } = require('node:child_process'), WebSocket = require('ws'), crypto = require('node:crypto');
const { UbvDemuxer } = require('./ubv'), { layout } = require('./layout');

class Tile {
  constructor(wall, i, rect, cams, cycle) { Object.assign(this, { wall, i, rect, cams, cycle }); this.n = 0; this.gen = 0; this.tries = 0; this.play(); if (cams.length > 1) this.ct = setInterval(() => { this.n = (this.n + 1) % this.cams.length; this.play(); }, cycle); }
  log(...a) { this.wall.log(`[${this.i + 1}]`, ...a); }
  async play() {
    const g = ++this.gen, id = this.cams[this.n], cam = this.wall.cams.get(id); clearTimeout(this.rt); clearTimeout(this.wd);
    if (this.ws) { this.ws.terminate(); this.ws = null; }
    if (!cam) return this.log('unknown camera', id);
    const ch = this.wall.channel(cam, this.rect.h), retry = (m) => { if (g !== this.gen) return; const d = Math.min(30000, 1000 * 2 ** this.tries++); this.log(`${cam.name || id}: ${m}, retrying in ${d / 1000} s`); if (this.ws) this.ws.terminate(); this.gen++; clearTimeout(this.wd); this.blank(); this.rt = setTimeout(() => this.play(), d); };
    try {
      const url = await this.wall.streamUrl(id, ch.id); if (g !== this.gen) return;
      const u = new URL(url), socket = await this.wall.pinner.connect(u.hostname, Number(u.port) || 443);
      if (g !== this.gen) return socket.destroy();
      const ws = (this.ws = new WebSocket(url, { headers: { playerId: crypto.randomUUID() }, createConnection: () => socket, perMessageDeflate: false, handshakeTimeout: 10000 }));
      // A backlog in the pipe is latency, not a buffer: the player is always that far behind the camera.
      // Keep it small. 128 KiB is about 4 s at 260 kbit/s and 0.5 s at 2 Mbit/s; maxLagBytes tunes it.
      // A player that keeps up never fills it, so a tight value costs nothing until it falls behind.
      const lagMax = this.wall.cfg.maxLagBytes || 128 * 1024;
      let player = null, wait = true;
      const alive = () => { clearTimeout(this.wd); this.wd = setTimeout(() => retry('silent stream'), 15000); }; alive();
      const demux = new UbvDemuxer((codec, frame, key) => {
        if (g !== this.gen) return; alive();
        if (key && wait) {
          wait = false; clearTimeout(this.bt); this.bt = null;
          if (player && player.dead) player = null; if (!player && this.player && this.player.codec === codec) player = this.player;
          if (!player || player.codec !== codec) { const old = this.player; player = this.player = this.spawn(codec, () => retry('player stopped')); if (old) setTimeout(() => old.kill(), 700); }
          this.tries = 0; this.log(`${cam.name || id}: ${codec} ${ch.width || '?'}x${ch.height || '?'}`);
        }
        if (wait) return;
        // Too far behind: drop whole frames until the next keyframe. Dropping is the only option --
        // a player that cannot draw fast enough will never catch up -- and the choice is only
        // between a jerky picture that is live and a smooth one that is minutes old.
        if (player.p.stdin.writableLength > lagMax) { wait = true; return this.log('player behind, skipping to the next keyframe'); }
        player.p.stdin.write(frame);
      });
      ws.on('message', (d) => { try { demux.push(d); } catch (e) { retry(e.message); } });
      ws.on('unexpected-response', (_q, r) => retry(`stream refused (HTTP ${r.statusCode})`));
      ws.on('error', (e) => retry(e.message)); ws.on('close', () => retry('stream closed'));
    } catch (e) { retry(e.message); }
  }
  // A frozen image would pass for live: with no stream after 5 s, the slot goes black.
  blank() { if (!this.bt) this.bt = setTimeout(() => { this.bt = null; if (this.player) { this.player.kill(); this.player = null; } }, 5000); }
  wake() { if (this.tries) { this.tries = 0; this.play(); } }
  spawn(codec, onExit) {
    const { x, y, w, h } = this.rect, c = this.wall.cfg;
    const p = spawn(process.env.MPV || 'mpv', ['--no-config', '--no-terminal', ...(c.debug ? [`--log-file=/tmp/viewport-mpv-${this.i + 1}.log`] : []), '--no-audio', '--osc=no', '--no-input-default-bindings', '--input-vo-keyboard=no', '--cursor-autohide=always', '--no-border', '--force-window=yes', '--keepaspect-window=no',
      `--geometry=${w}x${h}+${x}+${y}`, `--panscan=${this.wall.crop ? 1 : 0}`, `--title=viewport-${this.i}`, '--profile=low-latency', '--untimed', '--cache=no', `--hwdec=${(c.hwdec || {})[codec] || 'auto-safe'}`,
      `--demuxer-lavf-format=${codec === 'h265' ? 'hevc' : 'h264'}`, ...(c.mpvArgs || []), '-'], { stdio: ['pipe', 'inherit', 'inherit'] });
    const o = { p, codec, dead: false, kill() { o.dead = true; p.kill('SIGKILL'); } };
    p.stdin.on('error', () => {}); p.on('error', (e) => { this.log('mpv:', e.message); }); p.on('exit', () => { if (!o.dead && this.player === o) { this.player = null; onExit(); } });
    return o;
  }
  stop() { this.gen++; clearInterval(this.ct); clearTimeout(this.bt); clearTimeout(this.rt); clearTimeout(this.wd); if (this.ws) this.ws.terminate(); if (this.player) this.player.kill(); this.player = null; }
}

class Wall {
  constructor(o) { Object.assign(this, o); this.tiles = []; this.cams = new Map(); this.crop = false; }
  // Smallest enabled channel roughly covering the slot height, otherwise the largest.
  channel(cam, h) {
    const all = (cam.channels || []).filter((c) => c.enabled !== false).map((c) => ({ id: c.id, width: +c.width || 0, height: +c.height || 0 })).sort((a, b) => a.height - b.height), l = all.filter((c) => c.height <= (this.cfg.maxHeight || 9999));
    if (!l.length && all.length) return all[0]; // nothing under the limit: the smallest available
    return l.find((c) => c.height >= h * 0.7) || l[l.length - 1] || { id: 0 };
  }
  configure(cfg) {
    if (cfg.cameras) this.cams = new Map(cfg.cameras.map((c) => [c.id, c]));
    const slots = ((cfg.liveview && cfg.liveview.slots) || []).slice(0, 16), rects = slots.length ? layout(slots.length, this.screen.w, this.screen.h) : [];
    const want = slots.map((s, i) => {
      const cams = (s.cameras || []).filter((c) => this.cams.has(c)), t = +s.cycleInterval || 10, sec = t >= 1000 ? t / 1000 : t;
      return { rect: rects[i], cams, cycle: Math.max(3, sec) * 1000, key: JSON.stringify([rects[i], cams, sec, this.crop, cams.map((c) => this.channel(this.cams.get(c), rects[i].h).id)]) };
    });
    const old = this.tiles; // an unchanged slot keeps playing without interruption
    this.tiles = want.map((w, i) => { const o = old[i]; if (o && o.key === w.key) { old[i] = null; if (o.tile) o.tile.wake(); return o; } if (o) { o.tile && o.tile.stop(); old[i] = null; } return { key: w.key, tile: w.cams.length ? new Tile(this, i, w.rect, w.cams, w.cycle) : null }; });
    for (const o of old) if (o && o.tile) o.tile.stop();
    this.log(slots.length ? `liveview: ${slots.length} slot(s)` : 'no Live View assigned');
  }
  stop() { for (const t of this.tiles) if (t.tile) t.tile.stop(); this.tiles = []; }
}
module.exports = { Wall };
