// The logon screen.
import { Panel } from '../screen.js';
import { LineModePanel } from './linemode.js';
import { PrimaryMenu } from './menu.js';
import { SYSNAME } from '../../util.js';

const LOGO = [
  ' __  __ ___ _   _ ___ _____ ____      _    __  __ _____ ',
  '|  \\/  |_ _| \\ | |_ _|  ___|  _ \\    / \\  |  \\/  | ____|',
  '| |\\/| || ||  \\| || || |_  | |_) |  / _ \\ | |\\/| |  _|  ',
  '| |  | || || |\\  || ||  _| |  _ <  / ___ \\| |  | | |___ ',
  '|_|  |_|___|_| \\_|___|_|   |_| \\_\\/_/   \\_\\_|  |_|_____|',
];

export class LogonPanel extends Panel {
  constructor(ses) {
    super(ses);
    this.values = { userid: '', password: '' };
    this.modal = true;
    this.farewell = '';
  }

  render(s) {
    const c = Math.floor((this.cols - LOGO[0].length) / 2);
    s.text(1, 0, `${SYSNAME}`.padEnd(10) + ' '.repeat(this.cols - 30) + new Date().toISOString().slice(0, 10), 'blue');
    LOGO.forEach((l, i) => s.text(3 + i, c, l, i < 2 ? 'turquoise' : i < 4 ? 'blue' : 'pink'));
    s.center(9, 'A mainframe simulator in your browser', 'white');
    s.center(10, 'TSO/E  -  ISPF  -  JES2  -  SDSF  -  COBOL  -  SQL  -  FTP', 'turquoise');
    s.text(12, 0, '-'.repeat(31) + ' TSO/E LOGON ' + '-'.repeat(this.cols - 44), 'blue');
    s.text(14, 3, 'Enter LOGON parameters below:', 'green');
    s.text(16, 3, 'Userid    ===>', 'green');
    s.input(16, 18, 7, 'userid', this.values.userid, { upper: true, color: 'turquoise' });
    s.text(16, 30, 'New users get starter data sets on first logon.', 'blue');
    s.text(18, 3, 'Password  ===>', 'green');
    s.input(18, 18, 8, 'password', '', { hidden: true, color: 'turquoise' });
    s.text(18, 30, 'Not checked - this is a single-user demo system.', 'blue');
    s.text(20, 3, 'Procedure ===> ISPFPROC', 'green');
    if (this.farewell) s.text(this.rows - 3, 0, this.farewell, 'white');
    s.text(this.rows - 2, 0, 'PF1 ==> Help    PF3 ==> Clear    ENTER ==> Logon', 'blue');
    const short = this.ses.short;
    if (short) s.text(this.rows - 1, 0, short + (this.ses.long ? ' - ' + this.ses.long : ''), 'red');
    s.cursor('userid', this.values.userid.length ? Math.min(this.values.userid.length, 6) : 0);
  }

  input(ev) {
    this.farewell = '';
    if (ev.key === 'END' || ev.key === 'CANCEL') { this.values.userid = ''; return; }
    if (ev.key === 'HELP') {
      this.msg('IKJ56700A', 'Enter a userid of 1-7 characters, starting with a letter (for example USER01).');
      return;
    }
    const user = (this.values.userid || '').trim().toUpperCase();
    this.values.password = '';
    if (!user) { this.err('IKJ56700A ENTER USERID'); return; }
    if (!/^[A-Z#@$][A-Z0-9#@$]{0,6}$/.test(user) || user === 'SYS1') {
      this.err('IKJ56420I USERID INVALID', `${user} - use 1-7 letters or digits, starting with a letter.`);
      return;
    }
    const ses = this.ses;
    const isNew = !ses.sys.catalog.exists(`${user}.JCL`);
    ses.logon(user);
    const d = new Date();
    const lines = [
      `IKJ56455I ${user} LOGON IN PROGRESS AT ${d.toTimeString().slice(0, 8)} ON ${d.toDateString().slice(4).toUpperCase()}`,
      'IKJ56951I NO BROADCAST MESSAGES',
    ];
    if (isNew) {
      lines.push(
        `MF0001I WELCOME, ${user}. STARTER DATA SETS WERE ALLOCATED FOR YOU:`,
        `MF0002I   ${user}.JCL  .COBOL  .COPYLIB  .LOAD  .DATA.EMPLOYEE`,
        'MF0003I NEW HERE? CHOOSE T (TUTORIAL) ON THE MENU, TOPIC 1: FIRST STEPS.',
      );
    }
    const notes = ses.sys.jes.takeNotes(user);
    lines.push(...notes);
    ses.stack = [];
    ses.push(new PrimaryMenu(ses));
    ses.push(new LineModePanel(ses, lines, { thenPop: true }));
  }
}
