'use strict';
// Full-screen message (waiting for adoption, no Live View...), displayed by mpv.
// mpv's option parser truncates an --osd-msg1 value at a double quote, hence the escaping below.
const { spawn } = require('node:child_process');
class Status {
  constructor(cfg) { this.vo = (cfg.mpvArgs || []).filter((a) => a.startsWith('--vo=')); this.text = null; this.p = null; }
  show(text) {
    if (text === this.text && this.p) return; const old = this.p; this.text = text;
    const p = (this.p = spawn(process.env.MPV || 'mpv', ['--no-config', '--no-terminal', '--idle=yes', '--force-window=yes', '--fs', '--osc=no', '--no-input-default-bindings', '--cursor-autohide=always', ...this.vo,
      '--osd-level=1', '--osd-align-x=center', '--osd-align-y=center', '--osd-font-size=42', `--osd-msg1=${text.replace(/\$/g, '$$$$').replace(/"/g, "'")}`], { stdio: 'ignore' }));
    p.on('error', () => {}); p.on('exit', () => { if (this.p === p) this.p = null; });
    if (old) setTimeout(() => old.kill('SIGKILL'), 700);
  }
  hide() { this.text = null; if (this.p) this.p.kill('SIGKILL'); this.p = null; }
}
module.exports = { Status };
