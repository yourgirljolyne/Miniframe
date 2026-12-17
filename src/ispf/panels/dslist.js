// Option 3.2 (data set utility), 3.3 (move/copy) and 3.4 (DSLIST) with their sub-panels.
import { Panel, scrollAmount } from '../screen.js';
import { tsoName, validDsn, VOLSER } from '../../util.js';
import { openEditor } from './edit.js';
import { MemberList } from './entry.js';
import { LineModePanel } from './linemode.js';

const VIEWS = ['Volume', 'Space', 'Attrib'];

export class DslistEntry extends Panel {
  constructor(ses) {
    super(ses);
    const p = ses.profile.dslist || {};
    this.values = { cmd: '', level: p.level ?? (ses.prefix || ses.user), vol: '', view: p.view ?? '1' };
    this.helpTopic = 'dslist';
  }

  render(s) {
    this.header(s, 'Data Set List Utility');
    this.commandLine(s, 1, { label: 'Option ===>' });
    s.text(3, 3, 'blank Display data set list', 'green');
    s.text(5, 0, 'Enter one or both of the parameters below:', 'white');
    s.text(6, 3, 'Dsname Level . . .', 'green');
    s.input(6, 22, 44, 'level', this.values.level, { upper: true });
    s.text(7, 3, 'Volume serial  . .', 'green');
    s.input(7, 22, 6, 'vol', this.values.vol, { upper: true });
    s.text(9, 0, 'Data set list options', 'white');
    s.text(10, 3, 'Initial View . . .', 'green');
    s.input(10, 22, 1, 'view', this.values.view);
    s.text(10, 25, '1. Volume   2. Space   3. Attrib', 'turquoise');
    s.text(12, 0, 'Patterns: * matches within a qualifier, ** across qualifiers, % one character.', 'blue');
    s.text(13, 0, `Examples:  ${this.ses.prefix}   ${this.ses.prefix}.*.JCL   SYS1.**   **.COBOL`, 'blue');
    s.text(15, 0, 'In the list, type a line command next to a data set:', 'white');
    s.text(16, 3, 'E edit   V view   B browse   M member list   D delete   R rename', 'turquoise');
    s.text(17, 3, 'I info   SUB submit   = repeat   or any TSO command (/ is the name)', 'turquoise');
    this.pfKeys(s);
    s.cursor('level');
  }

  input(ev) {
    if (ev.key === 'END' || ev.key === 'CANCEL') { this.ses.pop(); return; }
    if (ev.key) return;
    const level = this.values.level.trim().replace(/^'|'$/g, '');
    const vol = this.values.vol.trim();
    if (!level && !vol) { this.err('Enter a level', 'Give a data set name level such as ' + this.ses.prefix + '.'); return; }
    this.ses.profile.dslist = { level, view: this.values.view };
    const view = Math.max(0, Math.min(2, Number(this.values.view || 1) - 1));
    this.ses.push(new DslistPanel(this.ses, level, view, vol));
  }
}

export class DslistPanel extends Panel {
  constructor(ses, level, view = 0, vol = '') {
    super(ses);
    this.level = level;
    this.vol = vol;
    this.view = view;
    this.values = { cmd: '', scroll: 'PAGE' };
    this.top = 0;
    this.notes = new Map();
    this.lc = new Map();
    this.lastCmd = null;
    this.helpTopic = 'dslist';
  }

  list() {
    let l = this.sys.catalog.list(this.level);
    if (this.vol) l = l.filter((e) => (e.volser || VOLSER) === this.vol);
    return l;
  }

  setField(name, v) {
    if (name.startsWith('lc:')) this.lc.set(name.slice(3), v.trim());
    else this.values[name] = v;
  }

  get first() { return this.ses.long ? 6 : 5; }
  get page() { return Math.max(1, this.bodyEnd() - this.first); }

  render(s) {
    const ses = this.ses;
    const list = this.list();
    s.text(0, 0, `DSLIST - Data Sets Matching ${this.level}`.slice(0, 55), 'blue');
    const right = `Row ${Math.min(list.length, this.top + 1)} of ${list.length}`;
    if (ses.short) s.text(0, this.cols - ses.short.length - 1, ses.short, ses.alarm ? 'red' : 'white');
    else s.text(0, this.cols - right.length - 1, right, 'blue');
    s.text(1, 0, 'Command ===>', 'green');
    s.input(1, 13, this.cols - 13 - 17, 'cmd', this.values.cmd, { hl: '' });
    s.text(1, this.cols - 16, 'Scroll ===>', 'green');
    s.input(1, this.cols - 4, 4, 'scroll', this.values.scroll, { upper: true, hl: '' });
    let r = 2;
    if (ses.long) s.text(r++, 0, ses.long.padEnd(this.cols - 1).slice(0, this.cols - 1), 'white', { hl: 'reverse' });
    r++;
    const head = ['Message           Volume', 'Tracks %Used   XT   Device', 'Dsorg  Recfm  Lrecl  Blksz'][this.view];
    s.text(r, 0, 'Command - Enter "/" to select action', 'blue');
    s.text(r, this.cols - 1 - head.length, head, 'blue');
    s.text(r + 1, 0, '-'.repeat(this.cols - 1), 'blue');
    r = this.first;
    this.top = Math.max(0, Math.min(this.top, Math.max(0, list.length - 1)));
    for (const e of list.slice(this.top)) {
      if (r >= this.bodyEnd()) break;
      s.input(r, 0, 8, 'lc:' + e.dsn, '', { upper: true });
      s.text(r, 9, e.dsn, 'turquoise');
      let info;
      if (this.view === 0) info = `${(this.notes.get(e.dsn) || '').padEnd(17)} ${e.volser || VOLSER}`;
      else if (this.view === 1) { const u = this.sys.catalog.usage(e.dsn); info = `${String(u.alloc).padStart(6)} ${String(u.pct).padStart(5)}   ${String(1).padStart(2)}   3390`; }
      else info = `${e.dsorg.padEnd(5)}  ${e.recfm.padEnd(5)}  ${String(e.lrecl).padStart(5)}  ${String(e.blksize).padStart(5)}`;
      s.text(r, this.cols - 1 - head.length, info.padEnd(head.length), this.view === 0 && this.notes.get(e.dsn) ? 'white' : 'green');
      r++;
    }
    if (r < this.bodyEnd()) {
      const end = list.length ? ' End of Data Set list ' : ' No data sets found ';
      const n = Math.floor((this.cols - 1 - end.length) / 2);
      s.text(r, 0, '*'.repeat(n) + end + '*'.repeat(this.cols - 1 - n - end.length), 'blue');
    }
    this.pfKeys(s, ' F1=Help  F3=Exit  F7=Up  F8=Down  F10=Left  F11=Right  F12=Cancel');
    const firstLc = s.fields.find((f) => f.name?.startsWith('lc:'));
    if (firstLc && !this.values.cmd) s.cursor(firstLc.name);
  }

  input(ev) {
    const list = this.list();
    const cmds = [];
    for (const [dsn, c] of this.lc) if (c) cmds.push({ dsn, c: c === '=' ? this.lastCmd : c });
    this.lc.clear();
    if (ev.key === 'UP' || ev.key === 'DOWN') {
      const amt = /^\d+$/.test(ev.cmd) ? Number(ev.cmd) : scrollAmount(this.values.scroll, this.page, ev.cursor?.r, this.first, ev.cmd);
      if (ev.key === 'DOWN') this.top = amt === Infinity ? Math.max(0, list.length - this.page) : this.top + amt;
      else this.top = amt === Infinity ? 0 : Math.max(0, this.top - amt);
      return;
    }
    if (ev.key === 'LEFT') { this.view = (this.view + 2) % 3; return; }
    if (ev.key === 'RIGHT') { this.view = (this.view + 1) % 3; return; }
    if ((ev.key === 'END' || ev.key === 'CANCEL') && !cmds.length) { this.ses.pop(); return; }
    for (const { dsn, c } of cmds) {
      if (!c) continue;
      this.lastCmd = c;
      if (!this.lineCommand(dsn, c)) return;
    }
    const cmd = ev.cmd;
    if (cmd) {
      const [verb, arg = ''] = cmd.toUpperCase().split(/\s+/);
      if (verb === 'L' || verb === 'LOCATE') {
        const i = list.findIndex((e) => e.dsn >= arg);
        this.top = i < 0 ? Math.max(0, list.length - 1) : i;
      } else if (verb === 'REFRESH' || verb === 'REF' || verb === 'RES' || verb === 'RESET') {
        this.notes.clear();
      } else if (verb === 'SHOWCMD' || verb === 'SORT') {
        this.msg(`${verb} accepted`);
      } else {
        this.err('Invalid command', `"${verb}" is not valid here. Use LOCATE, REFRESH, or line commands next to data sets.`);
        this.keep(cmd);
      }
    }
  }

  lineCommand(dsn, raw) {
    const c = raw.toUpperCase();
    const ses = this.ses;
    const e = this.sys.catalog.get(dsn);
    if (!e) { this.notes.set(dsn, 'Not cataloged'); return true; }
    const note = (n) => () => this.notes.set(dsn, n);
    switch (c) {
      case 'E': case 'V': case 'B': case 'S': case 'M': {
        const mode = { E: 'EDIT', V: 'VIEW', B: 'BROWSE', S: 'EDIT', M: 'EDIT' }[c];
        if (e.dsorg === 'PO') { ses.push(new MemberList(ses, { dsn, mode })); this.notes.set(dsn, 'Member list'); return false; }
        if (c === 'M') { this.err('Not a library', `${dsn} is sequential; M needs a partitioned data set.`); return false; }
        const r = openEditor(ses, { dsn, mode, onExit: (res) => res && this.notes.set(dsn, res) });
        if (r.error) { this.err(...r.error); return false; }
        ses.push(r.panel);
        return false;
      }
      case 'D':
        ses.push(new ConfirmPanel(ses, 'Confirm Delete', [
          `Data Set Name . . . : ${dsn}`,
          `Organization  . . . : ${e.dsorg === 'PO' ? 'Partitioned' : 'Sequential'}`,
          '',
          'Press ENTER to confirm the delete.',
          'Press F3 or F12 to cancel the delete.',
        ], () => {
          try { this.sys.catalog.delete(dsn); this.notes.set(dsn, 'Deleted'); ses.setMsg('Data set deleted', `${dsn} was deleted.`); } catch (err) { ses.setMsg('Delete failed', err.message, true); }
        }));
        return false;
      case 'R':
        ses.push(new RenamePanel(ses, dsn, (nn) => { this.notes.set(nn, 'Renamed'); }));
        return false;
      case 'I':
        ses.push(new InfoPanel(ses, dsn));
        return false;
      case 'SUB': case 'J':
        if (e.dsorg === 'PO') { this.err('Member required', 'SUB from DSLIST needs a sequential data set; use the member list for libraries.'); return false; }
        {
          const job = this.sys.jes.submit(this.sys.catalog.read(dsn), this.user);
          this.notes.set(dsn, 'Submitted');
          ses.push(new LineModePanel(ses, [`IKJ56250I JOB ${job.name}(${job.id}) SUBMITTED`], { thenPop: true }));
        }
        return false;
      case 'DL': case 'DOWNLOAD':
        if (e.dsorg === 'PO') { this.err('Member required', 'Download a library member from the member list, or use the File Transfer dialog.'); return false; }
        ses.action = { download: dsn };
        note('Downloaded')();
        return true;
      default: {
        // any other text is a TSO command; "/" stands for the quoted data set name
        const line = raw.includes('/') ? raw.replace(/\//g, `'${dsn}'`) : `${raw} '${dsn}'`;
        ses.runTso(line);
        this.notes.set(dsn, raw.split(/\s+/)[0].toUpperCase().slice(0, 17));
        return false;
      }
    }
  }
}

/** Generic confirmation: Enter does it, F3/F12 cancel. */
export class ConfirmPanel extends Panel {
  constructor(ses, title, lines, onYes) {
    super(ses);
    this.title = title;
    this.lines = lines;
    this.onYes = onYes;
  }
  render(s) {
    this.header(s, this.title);
    this.commandLine(s, 1);
    this.lines.forEach((l, i) => s.text(3 + i, 2, l, i < 2 ? 'turquoise' : 'white'));
    this.pfKeys(s, ' F1=Help    F3=Exit    F12=Cancel');
  }
  input(ev) {
    this.ses.pop();
    if (!ev.key) this.onYes();
    else this.ses.setMsg('Cancelled', 'Nothing was changed.');
  }
}

export class RenamePanel extends Panel {
  constructor(ses, dsn, onDone) {
    super(ses);
    this.dsn = dsn;
    this.onDone = onDone;
    this.values = { cmd: '', newname: dsn };
  }
  render(s) {
    this.header(s, 'Rename Data Set');
    this.commandLine(s, 1);
    s.text(3, 2, `Data Set Name . . : ${this.dsn}`, 'turquoise');
    s.text(5, 2, 'Enter new name below:', 'white');
    s.text(6, 2, 'Data Set Name . . .', 'green');
    s.input(6, 22, 46, 'newname', this.values.newname, { upper: true });
    this.pfKeys(s, ' F1=Help    F3=Exit    F12=Cancel');
    s.cursor('newname');
  }
  input(ev) {
    if (ev.key) { this.ses.pop(); return; }
    const nn = tsoName(this.values.newname.trim(), null).dsn;
    if (!validDsn(nn)) { this.err('Invalid data set name', `"${nn}" is not a valid name.`); return; }
    try { this.sys.catalog.rename(this.dsn, nn); } catch (e) { this.err('Rename failed', e.message); return; }
    this.ses.pop();
    this.onDone?.(nn);
    this.ses.setMsg('Data set renamed', `${this.dsn} renamed to ${nn}.`);
  }
}

export class InfoPanel extends Panel {
  constructor(ses, dsn) { super(ses); this.dsn = dsn; }
  render(s) {
    const d = this.sys.catalog.describe(this.dsn);
    this.header(s, 'Data Set Information');
    this.commandLine(s, 1);
    s.text(3, 0, `Data Set Name . . . : ${d.dsn}`, 'turquoise');
    s.text(5, 0, 'General Data', 'white');
    s.text(5, 42, 'Current Allocation', 'white');
    const left = [
      ['Volume serial . . . :', d.volser || VOLSER],
      ['Device type . . . . :', '3390'],
      ['Organization  . . . :', d.dsorg],
      ['Record format . . . :', d.recfm],
      ['Record length . . . :', String(d.lrecl)],
      ['Block size  . . . . :', String(d.blksize)],
      ['1st extent tracks . :', String(d.alloc)],
      ['Secondary tracks  . :', '15'],
      ['Data set name type  :', d.dsorg === 'PO' ? 'PDS' : ''],
      ['Owner . . . . . . . :', d.owner || ''],
    ];
    left.forEach(([k, v], i) => { s.text(6 + i, 2, k, 'green'); s.text(6 + i, 24, v, 'turquoise'); });
    const members = d.dsorg === 'PO' ? Object.keys(d.members || {}).length : null;
    const right = [
      ['Allocated tracks  . :', String(d.alloc)],
      ['Allocated extents . :', '1'],
      ...(members !== null ? [['Maximum dir. blocks :', '20'], ['Members . . . . . . :', String(members)]] : [['Records . . . . . . :', String(d.records ?? '')]]),
      ['', ''],
      ['Current Utilization', ''],
      ['Used tracks . . . . :', String(d.tracks)],
      ['Used bytes  . . . . :', String(d.bytes)],
      ['Creation date . . . :', d.createdYmd],
      ['Changed date  . . . :', d.changedYmd],
      ['Expiration date . . :', '***None***'],
    ];
    right.forEach(([k, v], i) => { s.text(6 + i, 44, k, k && !v ? 'white' : 'green'); s.text(6 + i, 66, v, 'turquoise'); });
    this.pfKeys(s, ' F1=Help    F3=Exit    F12=Cancel');
  }
  input() { this.ses.pop(); }
}

/** 3.2: allocate, rename, delete, information. */
export class DataSetUtility extends Panel {
  constructor(ses) {
    super(ses);
    this.values = { cmd: '', dsn: ses.profile.du || '' };
    this.helpTopic = 'utilities';
  }
  render(s) {
    this.header(s, 'Data Set Utility');
    this.commandLine(s, 1, { label: 'Option ===>' });
    const opts = [['A', 'Allocate new data set'], ['R', 'Rename entire data set'], ['D', 'Delete entire data set'], ['blank', 'Data set information']];
    opts.forEach(([o, d], i) => { s.text(3 + i, 3, o.padEnd(6), 'white'); s.text(3 + i, 10, d, 'turquoise'); });
    s.text(8, 0, 'Data Set Name . . .', 'green');
    s.input(8, 20, 46, 'dsn', this.values.dsn, { upper: true });
    s.text(10, 0, `Names without quotes get your prefix (${this.ses.prefix}). Example: 'USER01.NEW.DATA'`, 'blue');
    this.pfKeys(s);
    s.cursor(this.values.dsn ? 'cmd' : 'dsn');
  }
  input(ev) {
    if (ev.key === 'END' || ev.key === 'CANCEL') { this.ses.pop(); return; }
    if (ev.key) return;
    const opt = ev.cmd.toUpperCase();
    const raw = this.values.dsn.trim();
    this.ses.profile.du = raw;
    if (!raw) { this.err('Enter a data set name'); return; }
    const dsn = tsoName(raw, this.ses.prefix).dsn;
    if (!validDsn(dsn)) { this.err('Invalid data set name', `"${dsn}" is not a valid name.`); return; }
    const exists = this.sys.catalog.exists(dsn);
    if (opt === 'A') {
      if (exists) { this.err('Data set already exists', `${dsn} is already cataloged.`); return; }
      this.ses.push(new AllocatePanel(this.ses, dsn));
      return;
    }
    if (!exists) { this.err('Data set not cataloged', `'${dsn}' was not found in catalog.`); this.keep(opt); return; }
    if (opt === 'R') { this.ses.push(new RenamePanel(this.ses, dsn, (nn) => { this.values.dsn = `'${nn}'`; })); return; }
    if (opt === 'D') {
      this.ses.push(new ConfirmPanel(this.ses, 'Confirm Delete', [`Data Set Name . . . : ${dsn}`, '', '', 'Press ENTER to confirm the delete.', 'Press F3 or F12 to cancel the delete.'], () => {
        this.sys.catalog.delete(dsn);
        this.ses.setMsg('Data set deleted', `${dsn} was deleted.`);
      }));
      return;
    }
    if (!opt) { this.ses.push(new InfoPanel(this.ses, dsn)); return; }
    this.err('Invalid option', 'Use A, R, D or leave the option blank for information.');
  }
}

export class AllocatePanel extends Panel {
  constructor(ses, dsn) {
    super(ses);
    this.dsn = dsn;
    const like = /\.(COBOL|JCL|CNTL|COPYLIB|SOURCE|PROCLIB)$/.test(dsn);
    const load = /\.LOAD(LIB)?$/.test(dsn);
    this.values = { cmd: '', units: 'TRKS', pri: '15', sec: '15', dir: like || load ? '20' : '0', recfm: load ? 'U' : 'FB', lrecl: load ? '0' : '80', blksize: load ? '32760' : '27920', type: like || load ? 'PDS' : '' };
  }
  render(s) {
    this.header(s, 'Allocate New Data Set');
    this.commandLine(s, 1);
    s.text(3, 0, `Data Set Name  . . . : ${this.dsn}`, 'turquoise');
    const rows = [
      ['Management class . . .', null, 'STANDARD'],
      ['Space units  . . . . .', 'units', '(BLKS, TRKS, CYLS, KB, MB)'],
      ['Primary quantity . . .', 'pri', '(In above units)'],
      ['Secondary quantity . .', 'sec', '(In above units)'],
      ['Directory blocks . . .', 'dir', '(Zero for sequential data set)'],
      ['Record format  . . . .', 'recfm', '(FB, VB, F, V or U)'],
      ['Record length  . . . .', 'lrecl', ''],
      ['Block size . . . . . .', 'blksize', ''],
      ['Data set name type . .', 'type', '(PDS, LIBRARY or blank)'],
    ];
    rows.forEach(([label, name, hint], i) => {
      s.text(5 + i, 0, label, 'green');
      if (name) { s.input(5 + i, 24, 8, name, this.values[name], { upper: true }); s.text(5 + i, 34, hint, 'blue'); }
      else s.text(5 + i, 24, hint, 'turquoise');
    });
    this.pfKeys(s, ' F1=Help    F3=Exit    F12=Cancel');
    s.cursor('units');
  }
  input(ev) {
    if (ev.key) { this.ses.pop(); return; }
    const v = this.values;
    const recfm = v.recfm.trim().toUpperCase() || 'FB';
    if (!/^(F|FB|V|VB|U|FBA|VBA)$/.test(recfm)) { this.err('Invalid record format', 'Use FB, VB, F, V or U.'); return; }
    const lrecl = Number(v.lrecl);
    if (recfm !== 'U' && !(lrecl > 0 && lrecl <= 32760)) { this.err('Invalid record length', 'Give a record length from 1 to 32760.'); return; }
    const po = Number(v.dir) > 0 || /^(PDS|LIBRARY)$/i.test(v.type.trim());
    try {
      this.sys.catalog.allocate(this.dsn, { dsorg: po ? 'PO' : 'PS', recfm, lrecl, blksize: Number(v.blksize) || undefined, owner: this.user });
    } catch (e) { this.err('Allocation failed', e.message); return; }
    this.ses.pop();
    this.ses.setMsg('Data set allocated', `${this.dsn} was allocated (${po ? 'partitioned' : 'sequential'}, ${recfm}${recfm === 'U' ? '' : ' ' + lrecl}).`);
  }
}

/** 3.3: copy or move members and sequential data sets. */
export class MoveCopyUtility extends Panel {
  constructor(ses) {
    super(ses);
    this.values = { cmd: '', from: '', to: '', replace: '' };
    this.helpTopic = 'utilities';
  }
  render(s) {
    this.header(s, 'Move/Copy Utility');
    this.commandLine(s, 1, { label: 'Option ===>' });
    s.text(3, 3, 'C  Copy data set or member(s)', 'turquoise');
    s.text(4, 3, 'M  Move data set or member(s)', 'turquoise');
    s.text(6, 0, 'From Data Set Name  . .', 'green'); s.input(6, 24, 46, 'from', this.values.from, { upper: true });
    s.text(7, 0, 'To Data Set Name . . .', 'green'); s.input(7, 24, 46, 'to', this.values.to, { upper: true });
    s.text(8, 0, 'Replace like-named . .', 'green'); s.input(8, 24, 1, 'replace', this.values.replace, { upper: true }); s.text(8, 27, '(Y to replace existing members)', 'blue');
    s.text(10, 0, "Use MEMBER, * (all members) or a pattern in parentheses: 'USER01.COBOL(*)'", 'blue');
    s.text(11, 0, 'A sequential target receives the first member selected.', 'blue');
    this.pfKeys(s);
  }
  input(ev) {
    if (ev.key === 'END' || ev.key === 'CANCEL') { this.ses.pop(); return; }
    if (ev.key) return;
    const opt = ev.cmd.toUpperCase();
    if (opt !== 'C' && opt !== 'M') { this.err('Enter C or M', 'Option C copies, M moves.'); return; }
    const cat = this.sys.catalog;
    const from = tsoName(this.values.from.trim(), this.ses.prefix);
    const to = tsoName(this.values.to.trim(), this.ses.prefix);
    const fe = cat.get(from.dsn), te = cat.get(to.dsn);
    if (!fe) { this.err('From data set not found', `'${from.dsn}' is not cataloged.`); this.keep(opt); return; }
    if (!te) { this.err('To data set not found', `'${to.dsn}' is not cataloged. Allocate it with option 3.2 first.`); this.keep(opt); return; }
    const replace = this.values.replace === 'Y';
    let n = 0, skipped = 0;
    try {
      if (fe.dsorg === 'PO') {
        const pat = from.member || '*';
        const re = new RegExp('^' + pat.replace(/\*/g, '.*').replace(/%/g, '.') + '$');
        const mems = cat.members(from.dsn).filter((m) => re.test(m.name));
        if (!mems.length) { this.err('No members', `No members of ${from.dsn} match ${pat}.`); return; }
        for (const m of mems) {
          if (te.dsorg === 'PO') {
            const target = (!/[*%]/.test(pat) && to.member) ? to.member : m.name;
            if (cat.hasMember(to.dsn, target) && !replace) { skipped++; continue; }
            cat.write(to.dsn, target, cat.read(from.dsn, m.name), { user: this.user });
          } else { cat.write(to.dsn, null, cat.read(from.dsn, m.name), { user: this.user }); n++; if (opt === 'M') cat.deleteMember(from.dsn, m.name); break; }
          n++;
          if (opt === 'M') cat.deleteMember(from.dsn, m.name);
        }
      } else {
        const recs = cat.read(from.dsn);
        if (te.dsorg === 'PO') {
          if (!to.member) { this.err('Member required', 'Give a target member name, for example USER01.JCL(NEWMEM).'); return; }
          if (cat.hasMember(to.dsn, to.member) && !replace) { this.err('Member exists', 'Set Replace to Y to overwrite it.'); return; }
          cat.write(to.dsn, to.member, recs, { user: this.user });
        } else cat.write(to.dsn, null, recs, { user: this.user });
        n = 1;
        if (opt === 'M') cat.delete(from.dsn);
      }
    } catch (e) { this.err('Copy failed', e.message); return; }
    this.msg(`${n} ${opt === 'M' ? 'moved' : 'copied'}`, `${n} item(s) ${opt === 'M' ? 'moved' : 'copied'} to ${to.dsn}${skipped ? `; ${skipped} not replaced (set Replace to Y)` : ''}.`);
  }
}
