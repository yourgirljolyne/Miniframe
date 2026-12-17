// Edit/View entry panels and the member selection list.
import { Panel, scrollAmount } from '../screen.js';
import { tsoName, validDsn } from '../../util.js';
import { openEditor } from './edit.js';
import { LineModePanel } from './linemode.js';

const TITLES = { EDIT: 'Edit Entry Panel', VIEW: 'View Entry Panel', LIBRARY: 'Library Utility' };

export class EntryPanel extends Panel {
  constructor(ses, mode) {
    super(ses);
    this.mode = mode;
    const saved = ses.profile.entry || {};
    this.values = {
      cmd: '',
      proj: saved.proj ?? ses.prefix ?? ses.user,
      group: saved.group ?? 'JCL',
      type: saved.type ?? '',
      member: saved.member ?? '',
      dsn: saved.dsn ?? '',
    };
    this.helpTopic = 'editor';
  }

  render(s) {
    this.header(s, TITLES[this.mode]);
    this.commandLine(s, 1);
    const g = 'green';
    s.text(3, 0, 'ISPF Library:', 'white');
    s.text(4, 3, 'Project . . .', g); s.input(4, 17, 8, 'proj', this.values.proj, { upper: true });
    s.text(5, 3, 'Group . . . .', g); s.input(5, 17, 8, 'group', this.values.group, { upper: true });
    s.text(6, 3, 'Type  . . . .', g); s.input(6, 17, 8, 'type', this.values.type, { upper: true });
    s.text(7, 3, 'Member  . . .', g); s.input(7, 17, 8, 'member', this.values.member, { upper: true });
    s.text(7, 28, '(Blank or pattern for member selection list)', 'blue');
    s.text(9, 0, 'Other Partitioned or Sequential Data Set:', 'white');
    s.text(10, 3, 'Data Set Name . . .', g); s.input(10, 23, 46, 'dsn', this.values.dsn, { upper: true });
    s.text(12, 3, `Names without quotes get your TSO prefix (${this.ses.prefix}). Group/Type may be`, 'blue');
    s.text(13, 3, `left blank for two-level names such as ${this.ses.user}.COBOL.`, 'blue');
    s.text(15, 3, 'Your libraries:', 'white');
    const mine = this.sys.catalog.list(this.ses.prefix || this.ses.user).slice(0, Math.max(0, this.bodyEnd() - 17));
    mine.forEach((e, i) => s.text(16 + i, 5, `${e.dsn.padEnd(30)} ${e.dsorg === 'PO' ? 'library' : 'sequential'}${e.recfm === 'U' ? ' (load)' : ''}`, 'turquoise'));
    this.pfKeys(s, ' F1=Help    F3=Exit    F10=Actions  F12=Cancel');
    s.cursor(this.values.dsn ? 'dsn' : 'member');
  }

  input(ev) {
    if (ev.key === 'END' || ev.key === 'CANCEL') { this.ses.pop(); return; }
    if (ev.key) return;
    const v = this.values;
    this.ses.profile.entry = { proj: v.proj, group: v.group, type: v.type, member: v.member, dsn: v.dsn };
    let dsn, member;
    if (v.dsn.trim()) {
      const n = tsoName(v.dsn.trim(), this.ses.prefix);
      dsn = n.dsn; member = n.member;
    } else {
      dsn = [v.proj, v.group, v.type].map((x) => x.trim()).filter(Boolean).join('.');
      member = v.member.trim() || null;
    }
    if (!dsn || !validDsn(dsn)) { this.err('Invalid data set name', `"${dsn}" is not a valid data set name.`); return; }
    const e = this.sys.catalog.get(dsn);
    if (!e) { this.err('Data set not cataloged', `'${dsn}' was not found in catalog.`); return; }
    const mode = this.mode === 'LIBRARY' ? 'EDIT' : this.mode;
    if (e.dsorg === 'PO' && (!member || /[*%]/.test(member) || this.mode === 'LIBRARY')) {
      this.ses.push(new MemberList(this.ses, { dsn, mode, pattern: member }));
      return;
    }
    const r = openEditor(this.ses, { dsn, member, mode });
    if (r.error) { this.err(...r.error); return; }
    this.ses.push(r.panel);
  }
}

function memberMatcher(pattern) {
  if (!pattern) return () => true;
  const re = new RegExp('^' + pattern.toUpperCase().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/%/g, '.') + '$');
  return (n) => re.test(n);
}

const fmtDate = (iso) => (iso ? iso.slice(0, 10).replace(/-/g, '/') : '');
const fmtStamp = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${z(d.getMonth() + 1)}/${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}`;
};

/** Member selection list for a library. */
export class MemberList extends Panel {
  constructor(ses, { dsn, mode = 'EDIT', pattern = null }) {
    super(ses);
    this.dsn = dsn;
    this.mode = mode;
    this.pattern = pattern;
    this.values = { cmd: '', scroll: 'PAGE' };
    this.top = 0;
    this.notes = new Map();
    this.lc = new Map();
    this.prompt = new Map();
    this.lastCmd = null;
    this.sortKey = 'NAME';
    this.helpTopic = 'memberlist';
  }

  members() {
    let list;
    try { list = this.sys.catalog.members(this.dsn); } catch { return []; }
    const m = memberMatcher(this.pattern);
    list = list.filter((x) => m(x.name));
    if (this.sortKey === 'CHANGED') list.sort((a, b) => (b.changed || '').localeCompare(a.changed || ''));
    else if (this.sortKey === 'SIZE') list.sort((a, b) => b.size - a.size);
    else if (this.sortKey === 'ID') list.sort((a, b) => (a.user || '').localeCompare(b.user || '') || a.name.localeCompare(b.name));
    return list;
  }

  setField(name, v) {
    if (name.startsWith('lc:')) this.lc.set(name.slice(3), v.trim().toUpperCase());
    else if (name.startsWith('pr:')) this.prompt.set(name.slice(3), v.trim().toUpperCase());
    else this.values[name] = v;
  }

  get first() { return this.ses.long ? 5 : 4; }
  get page() { return Math.max(1, this.bodyEnd() - this.first - 0); }

  render(s) {
    const list = this.members();
    const ses = this.ses;
    const left = `${this.mode.padEnd(10)}${this.dsn}`;
    s.text(0, 0, left, 'blue');
    const right = `Row ${String(Math.min(list.length, this.top + 1)).padStart(5, '0')} of ${String(list.length).padStart(5, '0')}`;
    if (ses.short) s.text(0, this.cols - ses.short.length - 1, ses.short, ses.alarm ? 'red' : 'white');
    else s.text(0, this.cols - right.length - 1, right, 'blue');
    s.text(1, 0, 'Command ===>', 'green');
    s.input(1, 13, this.cols - 13 - 17, 'cmd', this.values.cmd, { hl: '' });
    s.text(1, this.cols - 16, 'Scroll ===>', 'green');
    s.input(1, this.cols - 4, 4, 'scroll', this.values.scroll, { upper: true, hl: '' });
    if (ses.long) s.text(2, 0, ses.long.padEnd(this.cols - 1).slice(0, this.cols - 1), 'white', { hl: 'reverse' });
    const h = this.first - 1;
    s.text(h, 0, '     Name     Prompt       Size   Created     Changed              ID', 'blue');
    this.top = Math.max(0, Math.min(this.top, Math.max(0, list.length - 1)));
    let r = this.first;
    for (const m of list.slice(this.top)) {
      if (r >= this.bodyEnd()) break;
      s.input(r, 1, 3, 'lc:' + m.name, '', { upper: true });
      s.text(r, 5, m.name.padEnd(8), 'turquoise');
      const note = this.notes.get(m.name);
      s.input(r, 14, 10, 'pr:' + m.name, note || '', { upper: true, hl: '', color: note ? 'white' : 'turquoise' });
      s.text(r, 25, `${String(m.size).padStart(6)}   ${fmtDate(m.created).padEnd(10)}  ${fmtStamp(m.changed).padEnd(19)}  ${m.user || ''}`, 'green');
      r++;
    }
    if (r < this.bodyEnd()) s.text(r, 5, list.length ? '**End**' : `**No members${this.pattern ? ' match ' + this.pattern : ''}**`, 'white');
    this.pfKeys(s);
    const firstLc = s.fields.find((f) => f.name?.startsWith('lc:'));
    if (firstLc && !this.values.cmd) s.cursor(firstLc.name);
  }

  input(ev) {
    const list = this.members();
    const cmds = [];
    for (const [name, c] of this.lc) if (c) cmds.push({ name, c: c === '=' ? this.lastCmd : c });
    this.lc.clear();
    const prompts = new Map(this.prompt);
    this.prompt.clear();

    if (ev.key === 'UP' || ev.key === 'DOWN') {
      const amt = /^\d+$/.test(ev.cmd) ? Number(ev.cmd) : scrollAmount(this.values.scroll, this.page, ev.cursor?.r, this.first, ev.cmd);
      if (ev.key === 'DOWN') this.top = amt === Infinity ? Math.max(0, list.length - this.page) : this.top + amt;
      else this.top = amt === Infinity ? 0 : Math.max(0, this.top - amt);
      return;
    }
    if ((ev.key === 'END' || ev.key === 'CANCEL') && !cmds.length) { this.ses.pop(); return; }

    for (const { name, c } of cmds) {
      if (!c) continue;
      this.lastCmd = c;
      if (!this.lineCommand(name, c, prompts.get(name))) return;
    }

    const cmd = ev.cmd;
    if (cmd) {
      const [verb, arg = ''] = cmd.toUpperCase().split(/\s+/);
      switch (verb) {
        case 'S': case 'SEL': case 'SELECT': case 'E': case 'EDIT': case 'V': case 'VIEW': case 'B': case 'BROWSE': {
          if (!arg) { this.err('Enter a member name', `Type ${verb} followed by a member name.`); this.keep(cmd); return; }
          const c = verb[0] === 'S' ? 'S' : verb[0];
          this.lineCommand(arg, c, null, true);
          return;
        }
        case 'L': case 'LOCATE': {
          const i = list.findIndex((m) => m.name >= arg);
          this.top = i < 0 ? Math.max(0, list.length - 1) : i;
          return;
        }
        case 'SORT':
          this.sortKey = ['CHANGED', 'SIZE', 'ID'].includes(arg) ? arg : 'NAME';
          this.msg(`Sorted by ${this.sortKey.toLowerCase()}`);
          return;
        case 'RES': case 'RESET': case 'REFRESH': case 'REF':
          this.notes.clear();
          this.pattern = arg || this.pattern;
          return;
        default:
          this.err('Invalid command', `"${verb}" is not valid here. Use S, E, V, B, L, SORT or RESET; or line commands next to members.`);
          this.keep(cmd);
      }
    }
  }

  /** Returns false when processing should stop (a panel was opened or an error shown). */
  lineCommand(name, c, prompt, fromCmd = false) {
    const cat = this.sys.catalog;
    const exists = cat.hasMember(this.dsn, name);
    if (!exists && !(fromCmd && (c === 'S' || c === 'E') && this.mode === 'EDIT')) {
      this.err('Member not found', `Member ${name} is not in ${this.dsn}.`);
      return false;
    }
    const open = (mode) => {
      const r = openEditor(this.ses, { dsn: this.dsn, member: name, mode, onExit: (res) => { if (res) this.notes.set(name, '*' + res); } });
      if (r.error) { this.err(...r.error); return false; }
      this.ses.push(r.panel);
      return false;
    };
    switch (c) {
      case 'S': return open(this.mode);
      case 'E': return open('EDIT');
      case 'V': return open('VIEW');
      case 'B': return open('BROWSE');
      case 'D':
        cat.deleteMember(this.dsn, name);
        this.msg('Member deleted', `${name} was deleted from ${this.dsn}.`);
        return true;
      case 'R': {
        const nn = (prompt || '').trim();
        if (!nn) { this.err('Enter new name', 'Type the new member name in the Prompt field, then R next to the member.'); return false; }
        try { cat.renameMember(this.dsn, name, nn); } catch (e) { this.err('Rename failed', e.message); return false; }
        this.notes.set(nn.toUpperCase(), '*Renamed');
        return true;
      }
      case 'SUB': case 'J': {
        const recs = cat.read(this.dsn, name);
        const job = this.sys.jes.submit(recs, this.user);
        this.notes.set(name, '*Submitted');
        this.ses.push(new LineModePanel(this.ses, [`IKJ56250I JOB ${job.name}(${job.id}) SUBMITTED`], { thenPop: true }));
        return false;
      }
      default:
        this.err('Invalid line command', `"${c}" is not valid here. Use S, E, V, B, D, R or SUB.`);
        return false;
    }
  }
}
