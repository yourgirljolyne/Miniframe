// Option 6: the ISPF Command Shell.
import { Panel } from '../screen.js';

export class CommandShell extends Panel {
  constructor(ses) {
    super(ses);
    this.history = ses.profile.shellHistory || (ses.profile.shellHistory = []);
    this.helpTopic = 'tso';
  }

  render(s) {
    this.header(s, 'ISPF Command Shell');
    s.text(1, 0, 'Enter TSO commands below:', 'green');
    s.text(3, 0, '===>', 'green');
    s.input(3, 5, this.cols - 7, 'cmd', this.values.cmd, { hl: '' });
    if (this.ses.long) s.text(4, 0, this.ses.long.padEnd(this.cols - 1).slice(0, this.cols - 1), 'white', { hl: 'reverse' });
    s.text(6, 0, 'Place cursor on choice and press enter to Retrieve command', 'blue');
    this.histRows = new Map();
    let r = 8;
    for (const h of this.history) {
      if (r >= this.bodyEnd() - 1) break;
      s.text(r, 0, '=> ' + h, 'turquoise');
      this.histRows.set(r, h);
      r++;
    }
    if (!this.history.length) {
      s.text(8, 0, 'Try:  LISTCAT     LISTDS COBOL MEMBERS     SUBMIT JCL(HELLO)     STATUS', 'blue');
      s.text(9, 0, '      CALL LOAD(HELLO)     TIME     PROFILE     HELP', 'blue');
    }
    this.pfKeys(s, ' F1=Help    F3=Exit    F12=Cancel');
    s.cursor('cmd', this.values.cmd.length);
  }

  input(ev) {
    if ((ev.key === 'END' || ev.key === 'CANCEL') && !ev.cmd) { this.ses.pop(); return; }
    if (ev.key) return;
    let cmd = ev.cmd;
    if (!cmd && ev.cursor && this.histRows.has(ev.cursor.r)) { this.values.cmd = this.histRows.get(ev.cursor.r); return; }
    if (!cmd) return;
    if (/^TSO\s/i.test(cmd)) cmd = cmd.slice(4).trim();
    const i = this.history.indexOf(cmd);
    if (i >= 0) this.history.splice(i, 1);
    this.history.unshift(cmd);
    if (this.history.length > 12) this.history.pop();
    this.ses.runTso(cmd);
  }
}
