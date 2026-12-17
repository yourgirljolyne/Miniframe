// ISPF Primary Option Menu, the Utilities menu, and option routing (=3.4 and friends).
import { Panel } from '../screen.js';
import { SYSNAME } from '../../util.js';
import { EntryPanel } from './entry.js';
import { DslistEntry, DataSetUtility, MoveCopyUtility } from './dslist.js';
import { CommandShell } from './shell.js';
import { SdsfMenu } from './sdsf.js';
import { SqlPanel } from './sql.js';
import { SettingsPanel, TutorialPanel, ForegroundPanel } from './misc.js';
import { ReadyPanel } from './linemode.js';

/** A menu: rows of [option, name, description]. */
class MenuPanel extends Panel {
  constructor(ses, title, options, { label = 'Option ===>' } = {}) {
    super(ses);
    this.title = title;
    this.options = options;
    this.label = label;
    this.firstRow = 4;
  }

  drawOptions(s, row, descWidth = 44) {
    this.optRows = new Map();
    for (const [opt, name, desc] of this.options) {
      if (row >= this.bodyEnd()) break;
      s.text(row, 1, opt.padEnd(3), 'white');
      s.text(row, 4, name.padEnd(12), 'turquoise');
      s.text(row, 17, desc.slice(0, descWidth), 'green');
      this.optRows.set(row, opt);
      row++;
    }
    return row;
  }

  /** Option chosen by typing it, or by placing the cursor on its row. */
  choice(ev) {
    let opt = ev.cmd.toUpperCase();
    if (!opt && ev.key === null && ev.cursor && this.optRows?.has(ev.cursor.r)) opt = this.optRows.get(ev.cursor.r);
    return opt;
  }
}

export class PrimaryMenu extends MenuPanel {
  constructor(ses) {
    super(ses, 'ISPF Primary Option Menu', [
      ['0', 'Settings', 'Terminal and user parameters'],
      ['1', 'View', 'Display source data or listings'],
      ['2', 'Edit', 'Create or change source data'],
      ['3', 'Utilities', 'Perform utility functions'],
      ['4', 'Foreground', 'Compile, link and run COBOL'],
      ['6', 'Command', 'Enter TSO commands'],
      ['D', 'SQL', 'Run SQL against the relational database'],
      ['S', 'SDSF', 'Manage jobs, job output and the log'],
      ['T', 'Tutorial', 'Learn how to use this system'],
      ['X', 'Exit', 'Leave ISPF and go to TSO READY'],
    ]);
    this.helpTopic = 'index';
  }

  render(s) {
    s.text(0, 1, 'Menu  Utilities  Compilers  Options  Status  Help', 'white');
    s.text(1, 0, '-'.repeat(this.cols - 1), 'blue');
    this.header2(s);
    this.commandLine(s, 3, { label: 'Option ===>' });
    const end = this.drawOptions(s, 5);
    const ses = this.ses;
    const info = [
      ['User ID . :', ses.user],
      ['Time. . . :', new Date().toTimeString().slice(0, 5)],
      ['Terminal. :', `3278-${ses.rows === 24 ? 2 : ses.rows === 32 ? 3 : ses.rows === 43 ? 4 : 5}`],
      ['Screen. . :', '1'],
      ['Language. :', 'ENGLISH'],
      ['Appl ID . :', 'ISR'],
      ['TSO logon :', 'ISPFPROC'],
      ['TSO prefix:', ses.prefix || ''],
      ['System ID :', SYSNAME],
      ['MVS acct. :', 'ACCT#'],
      ['Release . :', 'MF 1.0'],
    ];
    info.forEach(([k, v], i) => {
      if (5 + i >= this.bodyEnd()) return;
      s.text(5 + i, 59, k, 'green');
      s.text(5 + i, 71, v, 'turquoise');
    });
    if (end + 1 < this.bodyEnd() - 1) s.text(end + 1, 1, 'Enter X to leave ISPF, or put the cursor on an option and press Enter.', 'blue');
    this.pfKeys(s, ' F1=Help    F3=Exit    F10=Actions  F12=Cancel');
  }

  header2(s) {
    s.center(2, this.title, 'blue');
    const short = this.ses.short;
    if (short) s.text(2, this.cols - short.length, short, this.ses.alarm ? 'red' : 'white');
  }

  commandLine(s, row, opts) {
    s.text(row, 0, opts.label, 'green');
    s.input(row, opts.label.length + 1, this.cols - opts.label.length - 3, 'cmd', '', { hl: '' });
    if (this.ses.long) s.text(row + 1, 0, this.ses.long.padEnd(this.cols - 1).slice(0, this.cols - 1), 'white', { hl: 'reverse' });
  }

  input(ev) {
    if (ev.key === 'END' || ev.key === 'CANCEL') {
      if (!ev.cmd) { this.exit(); return; }
    }
    const opt = this.choice(ev);
    if (!opt) return;
    if (opt === 'X') { this.exit(); return; }
    const p = selectOption(this.ses, opt);
    if (p) this.ses.push(p);
    else this.keep(opt);
  }

  exit() {
    const ses = this.ses;
    ses.stack = [];
    ses.push(new ReadyPanel(ses, ['ISPF ENDED. TYPE ISPF TO RETURN OR LOGOFF TO END THE SESSION.']));
  }
}

export class UtilitiesMenu extends MenuPanel {
  constructor(ses) {
    super(ses, 'Utility Selection Panel', [
      ['1', 'Library', 'Browse, edit, view, rename, delete or submit members'],
      ['2', 'Data Set', 'Allocate, rename, delete or show data set information'],
      ['3', 'Move/Copy', 'Move or copy members or data sets'],
      ['4', 'Dslist', 'List data sets and act on them'],
    ]);
    this.helpTopic = 'utilities';
  }

  render(s) {
    this.header(s, this.title);
    this.commandLine(s, 1, { label: 'Option ===>' });
    this.drawOptions(s, 3, 60);
    this.pfKeys(s);
  }

  input(ev) {
    if (ev.key === 'END' || ev.key === 'CANCEL') { this.ses.pop(); return; }
    const opt = this.choice(ev);
    if (!opt) return;
    const p = selectOption(this.ses, '3.' + opt);
    if (p) this.ses.push(p);
    else this.keep(opt);
  }
}

/** Build the panel for an option path such as 2, 3.4 or S.ST. Returns null (with a message) if invalid. */
export function selectOption(ses, path) {
  const [first, ...rest] = String(path).toUpperCase().split('.');
  const sub = rest.join('.');
  switch (first) {
    case '0': return new SettingsPanel(ses);
    case '1': return new EntryPanel(ses, 'VIEW');
    case '2': return new EntryPanel(ses, 'EDIT');
    case '3':
      switch (sub) {
        case '': return new UtilitiesMenu(ses);
        case '1': return new EntryPanel(ses, 'LIBRARY');
        case '2': return new DataSetUtility(ses);
        case '3': return new MoveCopyUtility(ses);
        case '4': return new DslistEntry(ses);
        default: break;
      }
      break;
    case '4': return new ForegroundPanel(ses);
    case '6': return new CommandShell(ses);
    case 'D': case 'SQL': return new SqlPanel(ses);
    case 'S': case 'SDSF': {
      const p = new SdsfMenu(ses);
      if (sub) p.pendingCmd = sub;
      return p;
    }
    case 'T': case 'TUTOR': return new TutorialPanel(ses, 'index');
    default: break;
  }
  ses.setMsg('Invalid option', `The option "${path}" is not valid. Type one of the options listed on the menu.`, true);
  return null;
}
