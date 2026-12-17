// TSO line mode: output lines followed by " ***", and the READY prompt.
import { Panel } from '../screen.js';
import { PrimaryMenu } from './menu.js';

/** Shows lines a screenful at a time; " ***" waits for any key. */
export class LineModePanel extends Panel {
  constructor(ses, lines, { thenPop = true, onDone = null } = {}) {
    super(ses);
    this.lines = lines.length ? lines : [''];
    this.pos = 0;
    this.thenPop = thenPop;
    this.onDone = onDone;
    this.modal = true;
    delete this.values.cmd;
  }

  render(s) {
    const page = this.rows - 1;
    const chunk = this.lines.slice(this.pos, this.pos + page);
    let r = 0;
    for (const l of chunk) s.text(r++, 0, String(l).slice(0, this.cols), 'green');
    s.text(r, 0, ' ***', 'white');
    s.cursor(r, 5);
  }

  input() {
    const page = this.rows - 1;
    if (this.pos + page < this.lines.length) { this.pos += page; return; }
    if (this.thenPop) this.ses.pop();
    this.onDone?.();
  }
}

/** TSO READY mode (after ISPF option X): type commands; ISPF returns, LOGOFF ends. */
export class ReadyPanel extends Panel {
  constructor(ses, intro = []) {
    super(ses);
    this.buf = [...intro, 'READY'];
    this.modal = true;
    this.values = { line: '' };
    this.more = false;
  }

  render(s) {
    const room = this.rows - 1;
    if (this.buf.length > room) this.buf = this.buf.slice(-room);
    this.buf.forEach((l, i) => s.text(i, 0, String(l).slice(0, this.cols), 'green'));
    const r = this.buf.length;
    s.input(r, 0, this.cols - 1, 'line', '', { color: 'turquoise', hl: '' });
    s.cursor('line');
  }

  input(ev) {
    const line = (ev.values.line || '').trim();
    this.values.line = '';
    if (ev.key === 'ATTN') { this.buf.push('READY'); return; }
    if (!line) return;
    this.buf.push(line);
    const verb = line.split(/\s+/)[0].toUpperCase();
    if (verb === 'LOGOFF' || verb === 'LOGON') {
      const d = new Date();
      const user = this.ses.user;
      this.ses.logoff();
      this.ses.top.farewell = `IKJ56470I ${user} LOGGED OFF TSO AT ${d.toTimeString().slice(0, 8)} ON ${d.toDateString().slice(4).toUpperCase()}`;
      return;
    }
    if (verb === 'ISPF' || verb === 'ISPSTART' || verb === 'PDF') {
      this.ses.stack = [];
      this.ses.push(new PrimaryMenu(this.ses));
      return;
    }
    const r = this.ses.tso.run(line);
    this.buf.push(...r.lines, 'READY');
  }
}
