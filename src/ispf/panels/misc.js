// Settings (0), Foreground COBOL (4), and the Tutorial (T).
import { Panel } from '../screen.js';
import { tsoName, validDsn } from '../../util.js';
import { compile, toRecords } from '../../cobol/compiler.js';
import { EditPanel } from './edit.js';
import { TUTORIAL } from '../tutorial.js';

const THEMES = ['classic', 'ispf', 'amber', 'light'];

export class SettingsPanel extends Panel {
  constructor(ses) {
    super(ses);
    const p = ses.profile;
    this.values = {
      cmd: '',
      rows: String(ses.rows),
      theme: String(THEMES.indexOf(p.theme) + 1 || 1),
      pf: p.pfshow ? '/' : '',
      hi: p.hilite ? '/' : '',
      prefix: ses.prefix || '',
    };
    this.helpTopic = 'settings';
  }

  render(s) {
    this.header(s, 'ISPF Settings');
    this.commandLine(s, 1);
    s.text(3, 0, 'Terminal', 'white');
    s.text(4, 2, 'Screen rows  . . . .', 'green'); s.input(4, 23, 2, 'rows', this.values.rows); s.text(4, 27, '24, 32 or 43 (model 2, 3 or 4)', 'blue');
    s.text(5, 2, 'Colour scheme  . . .', 'green'); s.input(5, 23, 1, 'theme', this.values.theme); s.text(5, 27, '1 Classic 3270   2 ISPF blue   3 Amber   4 Paper', 'blue');
    s.text(7, 0, 'Options  (enter / to select)', 'white');
    s.input(8, 2, 1, 'pf', this.values.pf); s.text(8, 5, 'Show function keys at the bottom of panels', 'green');
    s.input(9, 2, 1, 'hi', this.values.hi); s.text(9, 5, 'Editor syntax highlighting (HILITE) on by default', 'green');
    s.text(11, 0, 'TSO', 'white');
    s.text(12, 2, 'Data set prefix  . .', 'green'); s.input(12, 23, 8, 'prefix', this.values.prefix, { upper: true }); s.text(12, 33, 'Added to names typed without quotes', 'blue');
    s.text(14, 0, 'Keyboard: Enter=ENTER  F1-F12=PF keys  Shift+F1-F12=PF13-24  Esc=ATTN/PA1', 'blue');
    s.text(15, 0, '          Tab/Shift+Tab=next/previous field  Ctrl+K or Ctrl+End=Erase EOF', 'blue');
    s.text(16, 0, '          Insert=insert mode  Home=first field  PgUp/PgDn=F7/F8  Ctrl+Enter=newline', 'blue');
    this.pfKeys(s, ' F1=Help    F3=Exit (saves)    F12=Cancel');
  }

  input(ev) {
    if (ev.key === 'CANCEL') { this.ses.pop(); return; }
    if (ev.key && ev.key !== 'END') return;
    const v = this.values;
    const rows = Number(v.rows);
    if (![24, 32, 43].includes(rows)) { this.err('Invalid screen size', 'Screen rows must be 24, 32 or 43.'); return; }
    const t = Number(v.theme);
    if (!(t >= 1 && t <= 4)) { this.err('Invalid colour scheme', 'Choose 1, 2, 3 or 4.'); return; }
    const prefix = v.prefix.trim().toUpperCase();
    if (prefix && !/^[A-Z#@$][A-Z0-9#@$]{0,7}$/.test(prefix)) { this.err('Invalid prefix', 'The prefix must be one qualifier of 1-8 characters.'); return; }
    const p = this.ses.profile;
    p.theme = THEMES[t - 1];
    p.pfshow = !!v.pf.trim();
    p.hilite = !!v.hi.trim();
    this.ses.rows = rows;
    this.ses.cols = 80;
    if (this.ses.tso) this.ses.tso.prefix = prefix || null;
    p.prefix = prefix || null;
    if (ev.key === 'END') { this.ses.pop(); this.ses.setMsg('Settings saved'); return; }
    this.msg('Settings saved', 'Your settings apply for the rest of this session.');
  }
}

/** Option 4: compile, link and optionally run a COBOL program without a batch job. */
export class ForegroundPanel extends Panel {
  constructor(ses) {
    super(ses);
    const u = ses.prefix || ses.user;
    const p = ses.profile.fore || {};
    this.values = { cmd: '', src: p.src ?? `'${u}.COBOL(HELLO)'`, copy: p.copy ?? `'${u}.COPYLIB'`, load: p.load ?? `'${u}.LOAD'`, opts: p.opts ?? '', link: p.link ?? 'Y', run: p.run ?? 'Y', parm: p.parm ?? '' };
    this.helpTopic = 'cobol';
  }

  render(s) {
    this.header(s, 'Foreground COBOL Compile');
    this.commandLine(s, 1);
    const rows = [
      ['Source member  . . .', 'src', 46, ''],
      ['Copy library . . . .', 'copy', 46, ''],
      ['Load library . . . .', 'load', 46, ''],
      ['Compiler options . .', 'opts', 30, 'e.g. MAP'],
      ['Link-edit  . . . . .', 'link', 1, 'Y or N - store the program in the load library'],
      ['Run after link . . .', 'run', 1, 'Y or N - CALL it and show its DISPLAY output'],
      ['Run PARM . . . . . .', 'parm', 30, ''],
    ];
    rows.forEach(([label, name, len, hint], i) => {
      s.text(3 + i, 0, label, 'green');
      s.input(3 + i, 21, len, name, this.values[name], { upper: name !== 'parm' });
      if (hint) s.text(3 + i, 23 + len, hint, 'blue');
    });
    s.text(11, 0, 'Press ENTER to compile. The listing opens in BROWSE; errors show as ==000nnn==> lines.', 'blue');
    s.text(12, 0, 'For batch compiles, edit and SUBMIT the COMPILE member of your JCL library.', 'blue');
    this.pfKeys(s, ' F1=Help    F3=Exit    F12=Cancel');
    s.cursor('src');
  }

  input(ev) {
    if (ev.key === 'END' || ev.key === 'CANCEL') { this.ses.pop(); return; }
    if (ev.key) return;
    const v = this.values;
    this.ses.profile.fore = { ...v, cmd: undefined };
    const cat = this.sys.catalog;
    const src = tsoName(v.src.trim(), this.ses.prefix);
    if (!src.member || !cat.hasMember(src.dsn, src.member)) { this.err('Source not found', `${src.dsn}(${src.member || '?'}) does not exist.`); return; }
    const copyLibs = v.copy.split(/[\s,]+/).filter(Boolean).map((x) => tsoName(x, this.ses.prefix).dsn);
    const getCopy = (name) => {
      for (const lib of copyLibs) if (cat.isPds(lib) && cat.hasMember(lib, name)) return cat.read(lib, name);
      if (cat.hasMember(src.dsn, name)) return cat.read(src.dsn, name);
      return null;
    };
    const res = compile(cat.read(src.dsn, src.member), getCopy, { options: v.opts });
    const out = [...res.listing];
    let summary = `Compile RC=${res.rc}`;
    if (res.program && res.rc <= 4 && v.link.toUpperCase() === 'Y') {
      const load = tsoName(v.load.trim(), this.ses.prefix).dsn;
      if (!validDsn(load) || !cat.isPds(load)) { this.err('Load library not found', `${load} must be an existing library (RECFM U).`); return; }
      cat.write(load, src.member, toRecords('MFLOAD', { ...res.program, statics: {} }), { user: this.user });
      out.push('', ` IEW2008I PROGRAM ${src.member} STORED IN ${load}.`);
      summary += `, stored as ${load}(${src.member})`;
      if (v.run.toUpperCase() === 'Y') {
        const parm = v.parm.trim();
        const r = this.ses.tso.run(`CALL '${load}(${src.member})'${parm ? ` '${parm.replace(/'/g, '')}'` : ''}`);
        out.push('', '-'.repeat(30) + ' PROGRAM OUTPUT ' + '-'.repeat(30), ...r.lines, '-'.repeat(76));
        summary += `, run RC=${r.rc}`;
      }
    }
    const p = new EditPanel(this.ses, { dsn: 'LISTING', mode: 'BROWSE', records: out.every((l) => /^[ 01-]/.test(l) || l === '') ? out.map((l) => l.slice(1)) : out, lang: null, title: `BROWSE    ${src.dsn}(${src.member}) LISTING - RC ${res.rc}` });
    if (res.rc > 4) {
      const firstErr = p.lines.findIndex((l) => /==\d+==>/.test(l.t));
      if (firstErr >= 0) p.top = firstErr;
    }
    this.ses.push(p);
    this.ses.setMsg(res.rc <= 4 ? 'Compile successful' : 'Compile errors', summary + '.', res.rc > 4);
  }
}

export class TutorialPanel extends Panel {
  constructor(ses, topic = 'index') {
    super(ses);
    this.topic = TUTORIAL[topic] ? topic : 'index';
    this.top = 0;
    this.values = { cmd: '' };
    this.helpTopic = 'index';
  }

  render(s) {
    const t = TUTORIAL[this.topic];
    this.header(s, `Tutorial - ${t.title}`);
    this.commandLine(s, 1);
    const first = this.ses.long ? 3 : 3;
    const room = this.bodyEnd() - first;
    const lines = t.lines;
    this.top = Math.max(0, Math.min(this.top, Math.max(0, lines.length - room)));
    this.linkRows = new Map();
    lines.slice(this.top, this.top + room).forEach((l, i) => {
      const m = /^\s*\[(\w+)\]\s+(.*)$/.exec(l);
      if (m && TUTORIAL[m[1]]) {
        s.text(first + i, 2, `${String(Object.keys(TUTORIAL).indexOf(m[1])).padStart(2)}  `, 'white');
        s.text(first + i, 6, m[2], 'turquoise');
        this.linkRows.set(first + i, m[1]);
      } else s.text(first + i, 0, l, /^[A-Z][A-Za-z /&-]+$/.test(l) && l.length < 40 ? 'white' : 'green');
    });
    const more = lines.length > this.top + room ? '  F8=More' : '';
    this.pfKeys(s, ` F1=Help  F3=Exit  F7=Back  F8=Forward  Enter a topic number or place the cursor on it${more}`.slice(0, this.cols - 1));
  }

  input(ev) {
    const t = TUTORIAL[this.topic];
    const room = this.bodyEnd() - 3;
    if (ev.key === 'END' || ev.key === 'CANCEL' || ev.key === 'RETURN') {
      if (this.topic !== 'index' && ev.key === 'END' && this.cameFromIndex) { this.topic = 'index'; this.top = 0; this.cameFromIndex = false; return; }
      this.ses.pop();
      return;
    }
    if (ev.key === 'DOWN') { this.top = Math.min(this.top + room, Math.max(0, t.lines.length - room)); return; }
    if (ev.key === 'UP') { this.top = Math.max(0, this.top - room); return; }
    let target = null;
    if (ev.cmd) {
      const keys = Object.keys(TUTORIAL);
      const n = Number(ev.cmd);
      target = Number.isInteger(n) && keys[n] ? keys[n] : TUTORIAL[ev.cmd.toLowerCase()] ? ev.cmd.toLowerCase() : null;
      if (!target) { this.err('Unknown topic', 'Type a topic number from the index.'); return; }
    } else if (ev.cursor && this.linkRows.has(ev.cursor.r)) target = this.linkRows.get(ev.cursor.r);
    else if (!ev.key && t.lines.length > this.top + room) { this.top += room; return; }
    if (target) { this.cameFromIndex = this.topic === 'index' || this.cameFromIndex; this.topic = target; this.top = 0; }
  }
}
