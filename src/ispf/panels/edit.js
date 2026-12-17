// The ISPF editor: EDIT, VIEW and BROWSE of members and sequential data sets.
// Prefix-area line commands, primary commands (FIND, CHANGE, SAVE, SUBMIT ...), HILITE.
import { Panel, scrollAmount } from '../screen.js';
import { hilite, langFor } from '../hilite.js';
import { CatalogError } from '../../storage/catalog.js';
import { LineModePanel } from './linemode.js';

let nextId = 1;
const mk = (t, extra = {}) => ({ id: nextId++, t: String(t ?? ''), ...extra });

const BLOCKS = new Set(['CC', 'MM', 'DD', 'RR', 'UCC', 'LCC', '>>', '<<']);
const SINGLES = new Set(['I', 'D', 'R', 'C', 'M', 'A', 'B', 'UC', 'LC', '>', '<', 'COLS', 'X', 'S', 'O', 'TS', 'TF', 'BNDS', 'MASK', 'TABS']);

export function ruler(from, width) {
  let s = '';
  for (let n = from + 1; n <= from + width; n++) s += n % 10 === 0 ? String((n / 10) % 10) : n % 5 === 0 ? '+' : '-';
  return s;
}

/** Parse "FIND 'a b' ALL 1 72" style operands. Strings may be quoted; C'x' is case-sensitive. */
export function parseOperands(text) {
  const toks = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === ' ') { i++; continue; }
    let m = /^([CcXxTt])?(['"])/.exec(text.slice(i));
    if (m) {
      const q = m[2];
      const start = i + m[0].length;
      let j = start;
      while (j < text.length && text[j] !== q) j++;
      toks.push({ s: text.slice(start, j), quoted: true, kind: (m[1] || '').toUpperCase() });
      i = j + 1;
      continue;
    }
    m = /^\S+/.exec(text.slice(i));
    toks.push({ s: m[0], quoted: false, kind: '' });
    i += m[0].length;
  }
  return toks;
}

export class EditPanel extends Panel {
  /**
   * opts: { dsn, member, mode: EDIT|VIEW|BROWSE, records, entry, isNew, title, onExit, lang }
   * BROWSE uses the same engine with no prefix area and no changes.
   */
  constructor(ses, opts) {
    super(ses);
    this.dsn = opts.dsn;
    this.member = opts.member || null;
    this.mode = opts.mode || 'EDIT';
    this.entry = opts.entry || { recfm: 'FB', lrecl: 80 };
    this.lrecl = this.entry.lrecl || 0;
    this.titleText = opts.title || null;
    this.onExit = opts.onExit || null;
    this.isNew = !!opts.isNew;
    const recs = opts.records || [];
    this.lines = recs.map((r) => mk(r));
    this.values = { cmd: '', scroll: this.mode === 'BROWSE' ? 'PAGE' : 'CSR' };
    this.top = 0;
    this.left = 0;
    this.changed = false;
    this.lang = opts.lang !== undefined ? opts.lang : langFor(this.dsn, recs);
    this.hiliteOn = ses.profile.hilite && this.mode !== 'BROWSE';
    this.caps = this.mode !== 'BROWSE' && (this.lang === 'COBOL' || this.lang === 'JCL' || (recs.length > 0 && !recs.some((r) => /[a-z]/.test(r))));
    this.lastFind = null;
    this.lastChange = null;
    this.wrap = false;
    this.prefixIn = new Map();
    this.textIn = new Map();
    this.cur = null;
    this.helpTopic = 'editor';
    const st = this.member && this.sys.catalog.get(this.dsn)?.members?.[this.member];
    this.vvmm = st ? `${String(st.vv).padStart(2, '0')}.${String(st.mm).padStart(2, '0')}` : null;
    if (this.mode === 'EDIT' && !this.lines.length) {
      this.insertTemp(-1, Math.max(1, this.page - 1));
      this.cur = { id: this.lines[0].id, col: 0 };
    }
  }

  get W() { return this.cols - (this.mode === 'BROWSE' ? 0 : 8); }
  get dataStart() { return this.ses.long ? 3 : 2; }
  get page() { return Math.max(1, this.bodyEnd() - this.dataStart); }
  get maxWidth() { return Math.max(this.lrecl || 0, ...this.lines.map((l) => l.t.length), this.W); }
  dataLines() { return this.lines.filter((l) => !l.special); }
  get name() { return this.member ? `${this.dsn}(${this.member})` : this.dsn; }

  /** Virtual rows: top marker, lines, bottom marker. */
  vrows() { return [{ kind: 'top' }, ...this.lines.map((l) => ({ kind: l.special || 'data', line: l })), { kind: 'bot' }]; }
  vindex(line) { return this.lines.indexOf(line) + 1; }

  setField(name, v) {
    if (name.startsWith('p:')) this.prefixIn.set(name.slice(2), v);
    else if (name.startsWith('t:')) this.textIn.set(Number(name.slice(2)), v);
    else this.values[name] = v;
  }

  // ------------------------------------------------------------------ render
  render(s) {
    const ses = this.ses;
    const mode = this.mode.padEnd(10);
    const title = this.titleText || `${mode}${this.name}${this.vvmm && this.mode !== 'BROWSE' ? ' - ' + this.vvmm : ''}`;
    s.text(0, 0, title.slice(0, this.cols - 30), 'blue');
    const right = this.mode === 'BROWSE'
      ? `Line ${String(Math.max(0, this.top - 1)).padStart(8, '0')} Col ${String(this.left + 1).padStart(3, '0')} ${String(this.left + this.W).padStart(3, '0')}`
      : `Columns ${String(this.left + 1).padStart(5, '0')} ${String(this.left + this.W).padStart(5, '0')}`;
    if (ses.short) s.text(0, this.cols - ses.short.length - 1, ses.short, ses.alarm ? 'red' : 'white');
    else s.text(0, this.cols - right.length - 1, right, 'blue');
    s.text(1, 0, 'Command ===>', 'green');
    s.input(1, 13, this.cols - 13 - 17, 'cmd', this.values.cmd, { hl: '' });
    s.text(1, this.cols - 16, 'Scroll ===>', 'green');
    s.input(1, this.cols - 4, 4, 'scroll', this.values.scroll, { upper: true, hl: '' });
    if (ses.long) s.text(2, 0, ses.long.padEnd(this.cols - 1).slice(0, this.cols - 1), 'white', { hl: 'reverse' });

    const rows = this.vrows();
    this.top = Math.max(0, Math.min(this.top, rows.length - 1));
    const W = this.W;
    let r = this.dataStart;
    const browse = this.mode === 'BROWSE';
    let cursorSet = false;
    for (let v = this.top; v < rows.length && r < this.bodyEnd(); v++, r++) {
      const row = rows[v];
      if (row.kind === 'top' || row.kind === 'bot') {
        const label = row.kind === 'top' ? ' Top of Data ' : ' Bottom of Data ';
        const width = browse ? this.cols : W + 1;
        const stars = Math.floor((width - label.length) / 2);
        const banner = '*'.repeat(stars) + label + '*'.repeat(width - stars - label.length);
        if (browse) { s.text(r, 0, banner.slice(0, this.cols - 1), 'blue'); continue; }
        if (row.kind === 'top') s.input(r, 0, 6, 'p:top', '******', { color: 'blue', hl: '', prefix: true });
        else s.text(r, 0, '******', 'blue');
        s.text(r, 7, banner.slice(0, W), 'blue');
        continue;
      }
      const line = row.line;
      if (browse) {
        const seg = line.t.slice(this.left, this.left + this.cols);
        s.text(r, 0, seg || ' ', 'green');
        continue;
      }
      let pfx;
      let pcolor = 'turquoise';
      if (line.pend) { pfx = line.pend.padEnd(6); pcolor = 'white'; }
      else if (row.kind === 'cols') { pfx = '=COLS>'; pcolor = 'red'; }
      else if (row.kind === 'msg') { pfx = '==MSG>'; pcolor = 'red'; }
      else if (line.temp) pfx = "''''''";
      else if (line.flag === 'chg') { pfx = '==CHG>'; pcolor = 'red'; }
      else if (line.flag === 'err') { pfx = '==ERR>'; pcolor = 'red'; }
      else pfx = String(this.dataLines().indexOf(line) + 1).padStart(6, '0');
      s.input(r, 0, 6, 'p:' + line.id, pfx, { color: pcolor, hl: '', prefix: true });
      if (row.kind === 'cols') { s.text(r, 7, ruler(this.left, W), 'blue'); continue; }
      if (row.kind === 'msg') { s.text(r, 7, line.t.slice(0, W), 'white'); continue; }
      const seg = line.t.slice(this.left, this.left + W);
      const opts = { color: 'green', hl: '' };
      if (this.hiliteOn && this.lang) opts.colors = hilite(this.lang, line.t).slice(this.left, this.left + W);
      else if (this.hiliteOn) opts.color = 'green';
      if (this.mode === 'VIEW') opts.color = opts.colors ? opts.color : 'green';
      s.input(r, 7, W, 't:' + line.id, seg, opts);
      if (this.cur && this.cur.id === line.id && !cursorSet) {
        const col = this.cur.col - this.left;
        s.cursor(r, this.cur.prefix ? 0 : 7 + Math.max(0, Math.min(W - 1, col)));
        cursorSet = true;
      }
    }
    if (!cursorSet) s.cursor('cmd');
    this.cur = null;
    if (ses.profile.pfshow && this.bodyEnd() < this.rows) {
      s.text(this.rows - 1, 0, browse
        ? ' F1=Help  F3=Exit  F5=Rfind  F7=Up  F8=Down  F10=Left  F11=Right  F12=Cancel'
        : ' F1=Help F3=Exit F5=Rfind F6=Rchange F7=Up F8=Down F10=Left F11=Right F12=Cancel', 'blue');
    }
  }

  // ------------------------------------------------------------------ input
  input(ev) {
    const typed = this.applyText();
    const lcmds = this.collectPrefix();
    this.dropBlankTemps(typed);

    if (lcmds.length || this.lines.some((l) => l.pend)) this.lineCommands(lcmds);

    const cmd = ev.cmd;
    const key = ev.key;
    if (cmd || key) this.primary(cmd, key, ev);
    else if (typed.length && !lcmds.length) {
      // typing into the last inserted line opens another one (ISPF "auto insert")
      const last = typed[typed.length - 1];
      if (last.wasTemp) {
        const at = this.lines.indexOf(last.line);
        this.insertTemp(at, 1);
        this.cur = { id: this.lines[at + 1].id, col: this.firstNonBlank(last.line) };
        this.ensureVisible(this.lines[at + 1]);
      }
    }
    if (!this.cur && ev.cursor?.field?.startsWith('t:')) {
      this.cur = { id: Number(ev.cursor.field.slice(2)), col: this.left + ev.cursor.offset };
    }
  }

  firstNonBlank(line) {
    const m = /\S/.exec(line.t);
    return m ? m.index : 0;
  }

  /** Merge typed segments into lines. Returns [{ line, wasTemp }]. */
  applyText() {
    const out = [];
    for (const [id, seg] of this.textIn) {
      const line = this.lines.find((l) => l.id === id);
      if (!line || line.special || this.mode === 'BROWSE') continue;
      let v = seg.replace(/\s+$/, '');
      if (this.caps) v = v.toUpperCase();
      const before = line.t.slice(0, this.left).padEnd(this.left);
      const after = line.t.slice(this.left + this.W);
      let t = after ? before + v.padEnd(this.W) + after : before + v;
      t = t.replace(/\s+$/, '');
      if (this.lrecl && this.entry.recfm?.startsWith('F') && t.length > this.lrecl) t = t.slice(0, this.lrecl);
      const wasTemp = !!line.temp;
      if (t !== line.t || wasTemp) {
        line.t = t;
        delete line.temp;
        this.changed = true;
      }
      out.push({ line, wasTemp });
    }
    this.textIn.clear();
    return out;
  }

  collectPrefix() {
    const out = [];
    for (const [id, raw] of this.prefixIn) {
      const line = id === 'top' ? 'top' : this.lines.find((l) => String(l.id) === id);
      if (!line) continue;
      let t = raw.trim().toUpperCase();
      // characters left over from the line number do not count
      const orig = line === 'top' ? '******' : (line.pend || '');
      if (raw.length === 6 && !line.pend) {
        const shown = line === 'top' ? '******' : this.prefixShown(line);
        let k = 6;
        while (k > 0 && raw[k - 1] === shown[k - 1]) k--;
        t = raw.slice(0, k).trim().toUpperCase();
      }
      if (orig && t === orig.trim()) continue;
      if (line !== 'top') delete line.pend;
      if (!t || /^[*'=0-9>]+$/.test(t)) continue;
      out.push({ line, text: t });
    }
    this.prefixIn.clear();
    // keep display order
    const order = (x) => (x.line === 'top' ? -1 : this.lines.indexOf(x.line));
    return out.sort((a, b) => order(a) - order(b));
  }

  prefixShown(line) {
    if (line.special === 'cols') return '=COLS>';
    if (line.temp) return "''''''";
    if (line.flag === 'chg') return '==CHG>';
    if (line.flag === 'err') return '==ERR>';
    return String(this.dataLines().indexOf(line) + 1).padStart(6, '0');
  }

  dropBlankTemps(typed) {
    const keep = new Set(typed.map((x) => x.line));
    this.lines = this.lines.filter((l) => !(l.temp && !keep.has(l) && !l.t));
  }

  insertTemp(afterIndex, n) {
    const add = Array.from({ length: n }, () => mk('', { temp: true }));
    this.lines.splice(afterIndex + 1, 0, ...add);
    return add;
  }

  // ------------------------------------------------------------------ line commands
  lineCommands(cmds) {
    if (this.mode === 'BROWSE') return;
    // pending commands from earlier interactions take part again
    const pend = this.lines.filter((l) => l.pend && !cmds.some((c) => c.line === l)).map((l) => ({ line: l, text: l.pend.trim() }));
    for (const l of this.lines) delete l.pend;
    const all = [...pend, ...cmds].sort((a, b) => (a.line === 'top' ? -1 : this.lines.indexOf(a.line)) - (b.line === 'top' ? -1 : this.lines.indexOf(b.line)));

    const parsed = [];
    for (const c of all) {
      let m = /^(\d+)([A-Z<>]+)$/.exec(c.text) || null;
      let name, n;
      if (m) { name = m[2]; n = Number(m[1]); } else {
        m = /^(COLS|UCC|LCC|UC|LC|CC|MM|DD|RR|>>|<<|[A-Z]|>|<)(\d*)$/.exec(c.text);
        if (!m) { this.flagErr(c.line, `Invalid line command "${c.text}"`); return; }
        name = m[1]; n = m[2] ? Number(m[2]) : null;
      }
      if (!BLOCKS.has(name) && !SINGLES.has(name)) { this.flagErr(c.line, `Invalid line command "${c.text}"`); return; }
      if (c.line === 'top' && !['I', 'A'].includes(name)) { this.flagErr(c.line, `"${name}" is not valid on the Top of Data line`); return; }
      parsed.push({ ...c, name, n });
    }

    const open = new Map();
    const blocks = [];
    const singles = [];
    for (const p of parsed) {
      if (BLOCKS.has(p.name)) {
        if (open.has(p.name)) { blocks.push({ name: p.name, from: open.get(p.name).line, to: p.line, n: p.n ?? open.get(p.name).n }); open.delete(p.name); }
        else open.set(p.name, p);
      } else singles.push(p);
    }
    let pending = false;
    for (const p of open.values()) { p.line.pend = p.text; pending = true; this.msg(`${p.name} pending`, `Enter the other ${p.name} line command to mark the end of the block.`); }

    const dest = singles.find((p) => p.name === 'A' || p.name === 'B');
    const srcs = [
      ...singles.filter((p) => p.name === 'C' || p.name === 'M').map((p) => ({ name: p.name, from: p.line, to: this.nth(p.line, (p.n || 1) - 1), text: p.text })),
      ...blocks.filter((b) => b.name === 'CC' || b.name === 'MM').map((b) => ({ name: b.name[0], from: b.from, to: b.to, text: b.name })),
    ];
    if (srcs.length && !dest) {
      for (const s of srcs) {
        if (s.text.length <= 2 && (s.text === 'CC' || s.text === 'MM')) { s.from.pend = s.text; s.to.pend = s.text; } else s.from.pend = s.text;
      }
      this.msg('Command pending', 'Enter an A (after) or B (before) line command to say where the lines go.');
      pending = true;
    } else if (dest && !srcs.length) {
      if (dest.line !== 'top') dest.line.pend = dest.text;
      this.msg('Command pending', 'Enter C, CC, M or MM to say which lines to copy or move.');
      pending = true;
    } else if (srcs.length > 1) {
      this.err('Conflicting commands', 'Only one copy or move can be done at a time.');
      return;
    } else if (srcs.length === 1) {
      const s = srcs[0];
      const a = this.lines.indexOf(s.from), b = this.lines.indexOf(s.to);
      const lo = Math.min(a, b), hi = Math.max(a, b);
      const chunk = this.lines.slice(lo, hi + 1).filter((l) => !l.special);
      if (s.name === 'M') this.lines = this.lines.filter((l) => !chunk.includes(l));
      const copies = chunk.map((l) => mk(s.name === 'C' ? l.t : l.t));
      let at = dest.line === 'top' ? 0 : this.lines.indexOf(dest.line) + (dest.name === 'A' ? 1 : 0);
      if (dest.line !== 'top' && at < 0) at = 0;
      this.lines.splice(at, 0, ...copies);
      this.changed = true;
    }

    // other single commands
    const del = new Set();
    for (const p of singles) {
      const at = p.line === 'top' ? -1 : this.lines.indexOf(p.line);
      const n = p.n ?? 1;
      switch (p.name) {
        case 'I': {
          const add = this.insertTemp(at, Math.min(n, 999));
          this.cur = { id: add[0].id, col: at >= 0 ? this.firstNonBlank(this.lines[at]) : 0 };
          break;
        }
        case 'D': for (let k = 0; k < n && at + k < this.lines.length; k++) del.add(this.lines[at + k]); break;
        case 'R': if (!p.line.special) { this.lines.splice(at + 1, 0, ...Array.from({ length: n }, () => mk(p.line.t))); this.changed = true; } break;
        case 'UC': case 'LC':
          for (let k = 0; k < n && at + k < this.lines.length; k++) this.caseLine(this.lines[at + k], p.name === 'UC');
          break;
        case '>': case '<':
          for (let k = 0; k < 1 && at + k < this.lines.length; k++) this.shift(this.lines[at + k], p.name === '>' ? (p.n ?? 2) : -(p.n ?? 2));
          break;
        case 'COLS': this.lines.splice(at + 1, 0, mk('', { special: 'cols' })); break;
        case 'A': case 'B': case 'C': case 'M': break;
        default: this.flagErr(p.line, `Line command "${p.name}" is not supported by this editor`); break;
      }
    }
    for (const b of blocks) {
      const a = this.lines.indexOf(b.from), z = this.lines.indexOf(b.to);
      const lo = Math.min(a, z), hi = Math.max(a, z);
      const range = this.lines.slice(lo, hi + 1);
      switch (b.name) {
        case 'DD': range.forEach((l) => del.add(l)); break;
        case 'RR': {
          const n = b.n || 1;
          const dup = [];
          for (let k = 0; k < n; k++) dup.push(...range.filter((l) => !l.special).map((l) => mk(l.t)));
          this.lines.splice(hi + 1, 0, ...dup);
          this.changed = true;
          break;
        }
        case 'UCC': case 'LCC': range.forEach((l) => this.caseLine(l, b.name === 'UCC')); break;
        case '>>': case '<<': range.forEach((l) => this.shift(l, (b.name === '>>' ? 1 : -1) * (b.n || 2))); break;
        default: break;
      }
    }
    if (del.size) {
      const dataDeleted = [...del].filter((l) => !l.special).length;
      this.lines = this.lines.filter((l) => !del.has(l));
      if (dataDeleted) this.changed = true;
    }
    if (!pending && this.ses.short.endsWith('pending')) this.ses.setMsg('', '');
  }

  nth(line, k) {
    const i = this.lines.indexOf(line);
    return this.lines[Math.min(this.lines.length - 1, i + k)];
  }

  caseLine(l, upper) {
    if (l.special) return;
    const t = upper ? l.t.toUpperCase() : l.t.toLowerCase();
    if (t !== l.t) { l.t = t; this.changed = true; }
  }

  shift(l, n) {
    if (l.special) return;
    if (n > 0) {
      let t = ' '.repeat(n) + l.t;
      if (this.lrecl && t.replace(/\s+$/, '').length > this.lrecl) { l.flag = 'err'; this.err('Data shifting incomplete', 'Shifting would lose data past the record length.'); t = t.slice(0, this.lrecl); }
      l.t = t.replace(/\s+$/, '');
    } else {
      const k = Math.min(-n, /^ */.exec(l.t)[0].length);
      l.t = l.t.slice(k);
    }
    this.changed = true;
  }

  flagErr(line, text) {
    if (line && line !== 'top') line.flag = 'err';
    this.err('Invalid line command', text);
  }

  // ------------------------------------------------------------------ primary commands
  primary(cmd, key, ev) {
    let verb = '';
    let rest = '';
    if (cmd) {
      const m = /^(\S+)\s*(.*)$/.exec(cmd);
      verb = m[1].toUpperCase();
      rest = m[2];
      if (/^&/.test(verb)) verb = verb.slice(1);
    }
    if (key === 'UP' || key === 'DOWN' || key === 'LEFT' || key === 'RIGHT') return this.scroll(key, cmd, ev);
    if (key === 'END' && !cmd) return this.end();
    if (key === 'CANCEL' && !cmd) return this.cancel();
    if (key === 'RFIND' && !cmd) return this.rfind(ev);
    if (key === 'RCHANGE' && !cmd) return this.rchange(ev);
    if (key === 'ATTN') return;

    const browse = this.mode === 'BROWSE';
    switch (verb) {
      case 'SAVE':
        if (this.mode !== 'EDIT') { this.err('Command not allowed', `SAVE is not allowed in ${this.mode} mode.`); return; }
        this.save();
        return;
      case 'END': return this.end();
      case 'CANCEL': case 'CAN': return this.cancel();
      case 'RETURN': return this.end(true);
      case 'RESET': case 'RES':
        this.lines = this.lines.filter((l) => !l.special);
        for (const l of this.lines) { delete l.flag; delete l.pend; }
        return;
      case 'TOP': this.top = 0; return;
      case 'BOTTOM': case 'BOT': this.top = Math.max(0, this.vrows().length - this.page); return;
      case 'UP': case 'DOWN': case 'LEFT': case 'RIGHT': return this.scroll(verb, rest, ev);
      case 'LOCATE': case 'L': {
        const n = Number(rest.trim());
        if (!Number.isInteger(n) || n < 0) { this.err('Invalid line number', 'LOCATE needs a line number, for example L 120.'); this.keep(cmd); return; }
        const dl = this.dataLines();
        if (n === 0) { this.top = 0; return; }
        const line = dl[Math.min(n, dl.length) - 1];
        this.top = line ? this.vindex(line) : 0;
        return;
      }
      case 'FIND': case 'F': return this.find(rest, ev, cmd);
      case 'CHANGE': case 'C': case 'CHG':
        if (browse) { this.err('Command not allowed', 'CHANGE is not allowed in BROWSE.'); return; }
        return this.change(rest, ev, cmd);
      case 'RFIND': return this.rfind(ev);
      case 'RCHANGE': return this.rchange(ev);
      case 'CAPS': {
        const v = rest.trim().toUpperCase();
        this.caps = v !== 'OFF';
        this.msg(`CAPS ${this.caps ? 'ON' : 'OFF'}`, this.caps ? 'Data you type is changed to upper case.' : 'Data you type keeps its case.');
        return;
      }
      case 'HILITE': case 'HI': {
        const v = rest.trim().toUpperCase();
        if (!v || v === 'ON' || v === 'AUTO') { this.hiliteOn = true; if (v === 'AUTO') this.lang = langFor(this.dsn, this.dataLines().map((l) => l.t)); }
        else if (v === 'OFF') this.hiliteOn = false;
        else if (['COBOL', 'JCL', 'SQL'].includes(v)) { this.hiliteOn = true; this.lang = v; }
        else { this.err('Invalid HILITE operand', 'Use HILITE ON, OFF, AUTO, COBOL, JCL or SQL.'); return; }
        this.msg(`HILITE ${this.hiliteOn ? this.lang || 'ON' : 'OFF'}`);
        return;
      }
      case 'SUBMIT': case 'SUB': {
        const recs = this.dataLines().map((l) => l.t);
        if (!recs.some((r) => r.startsWith('//'))) { this.err('No JCL', 'This data does not look like JCL - nothing was submitted.'); return; }
        const job = this.sys.jes.submit(recs, this.user);
        this.ses.push(new LineModePanel(this.ses, [`IKJ56250I JOB ${job.name}(${job.id}) SUBMITTED`], { thenPop: true }));
        return;
      }
      case 'COLS': {
        const has = this.lines.find((l) => l.special === 'cols');
        if (has) this.lines = this.lines.filter((l) => l !== has);
        else {
          const rows = this.vrows();
          const first = rows[Math.max(1, this.top)]?.line;
          const at = first ? this.lines.indexOf(first) : 0;
          this.lines.splice(Math.max(0, at), 0, mk('', { special: 'cols' }));
        }
        return;
      }
      case 'NUMBER': case 'NUM': case 'UNNUM': case 'NONUMBER': case 'PROFILE': case 'PROF': case 'BOUNDS': case 'BNDS': case 'NULLS': case 'RECOVERY': case 'REC': case 'AUTOSAVE':
        this.msg(`${verb} accepted`, `${verb} is accepted for compatibility; this editor keeps its own defaults.`);
        return;
      case 'UNDO':
        this.err('UNDO not available', 'This editor has no undo. CANCEL leaves without saving changes.');
        return;
      default:
        if (!verb) return;
        this.err('Invalid command', `"${verb}" is not an editor command. Try FIND, CHANGE, SAVE, SUBMIT, RESET, HILITE or CANCEL.`);
        this.keep(cmd);
    }
  }

  scroll(dir, amountCmd, ev) {
    const rowsN = this.vrows().length;
    const page = this.page;
    if (dir === 'LEFT' || dir === 'RIGHT') {
      const amt = /^\d+$/.test(amountCmd || '') ? Number(amountCmd) : /^M/i.test(amountCmd || '') ? Infinity : this.W;
      const maxLeft = Math.max(0, this.maxWidth - this.W);
      this.left = dir === 'LEFT' ? Math.max(0, this.left - amt) : Math.min(maxLeft, this.left + (amt === Infinity ? maxLeft : amt));
      return;
    }
    let amt;
    const cursorRow = ev?.cursor?.r;
    if (/^\d+$/.test(amountCmd || '')) amt = Number(amountCmd);
    else amt = scrollAmount(this.values.scroll, page, cursorRow, this.dataStart, amountCmd);
    if (String(this.values.scroll).toUpperCase().startsWith('C') && !/^\d+$/.test(amountCmd || '') && !/^M/i.test(amountCmd || '')) {
      if (cursorRow !== undefined && cursorRow >= this.dataStart && cursorRow < this.dataStart + page) {
        const offs = cursorRow - this.dataStart;
        amt = dir === 'DOWN' ? (offs || page) : (page - 1 - offs || page);
      } else amt = page;
    }
    if (dir === 'DOWN') this.top = amt === Infinity ? Math.max(0, rowsN - page) : Math.min(rowsN - 1, this.top + amt);
    else this.top = amt === Infinity ? 0 : Math.max(0, this.top - amt);
  }

  ensureVisible(line) {
    const v = this.vindex(line);
    if (v < this.top || v >= this.top + this.page) this.top = Math.max(0, v - 1);
  }

  // ------------------------------------------------------------------ find / change
  parseFind(text) {
    const toks = parseOperands(text);
    const o = { str: null, dir: 'NEXT', exact: false, word: false, prefix: false, suffix: false, c1: null, c2: null };
    for (const t of toks) {
      const u = t.s.toUpperCase();
      if (!t.quoted && ['NEXT', 'PREV', 'FIRST', 'LAST', 'ALL'].includes(u)) o.dir = u;
      else if (!t.quoted && ['WORD', 'PREFIX', 'SUFFIX', 'CHARS', 'CHAR', 'PRE', 'SUF'].includes(u)) {
        if (u === 'WORD') o.word = true; else if (u.startsWith('PRE')) o.prefix = true; else if (u.startsWith('SUF')) o.suffix = true;
      } else if (!t.quoted && /^\d+$/.test(u) && o.str !== null) { if (o.c1 === null) o.c1 = Number(u); else o.c2 = Number(u); }
      else if (o.str === null) { o.str = t.s; o.exact = t.kind === 'C'; }
      else if (o.repl === undefined) { o.repl = t.s; }
    }
    return o;
  }

  /** All matches in a line: array of columns. */
  matches(t, o) {
    const hay = o.exact ? t : t.toUpperCase();
    const needle = o.exact ? o.str : o.str.toUpperCase();
    const out = [];
    if (!needle) return out;
    const lo = o.c1 ? o.c1 - 1 : 0;
    const hi = o.c2 ? o.c2 : (o.c1 && o.c2 === null && o.c1 ? o.c1 - 1 + needle.length : Infinity);
    let i = hay.indexOf(needle, lo);
    const isW = (ch) => /[A-Za-z0-9#@$-]/.test(ch || '');
    while (i >= 0 && i + needle.length <= (hi === Infinity ? hay.length : hi)) {
      const before = isW(hay[i - 1]), after = isW(hay[i + needle.length]);
      if ((!o.word || (!before && !after)) && (!o.prefix || (!before && after)) && (!o.suffix || (before && !after))) out.push(i);
      i = hay.indexOf(needle, i + 1);
    }
    return out;
  }

  /** Where the search starts: cursor position in the data, else the top of the display. */
  startPos(ev) {
    const f = ev?.cursor?.field;
    const dl = this.lines;
    if (f && f.startsWith('t:')) {
      const line = dl.find((l) => l.id === Number(f.slice(2)));
      if (line) return { i: dl.indexOf(line), col: this.left + ev.cursor.offset };
    }
    if (f && f.startsWith('p:') && f !== 'p:top') {
      const line = dl.find((l) => String(l.id) === f.slice(2));
      if (line) return { i: dl.indexOf(line), col: -1 };
    }
    const first = this.vrows()[Math.max(1, this.top)];
    return { i: first?.line ? dl.indexOf(first.line) : 0, col: -1 };
  }

  locateMatch(o, ev, { wrapFrom = null } = {}) {
    const dl = this.lines;
    const scan = (i) => (dl[i] && !dl[i].special ? this.matches(dl[i].t, o) : []);
    if (o.dir === 'FIRST' || o.dir === 'ALL') {
      for (let i = 0; i < dl.length; i++) { const m = scan(i); if (m.length) return { i, col: m[0] }; }
      return null;
    }
    if (o.dir === 'LAST') {
      for (let i = dl.length - 1; i >= 0; i--) { const m = scan(i); if (m.length) return { i, col: m[m.length - 1] }; }
      return null;
    }
    const start = wrapFrom || this.startPos(ev);
    if (o.dir === 'PREV') {
      for (let i = start.i; i >= 0; i--) {
        const m = scan(i).filter((c) => i < start.i || c < start.col);
        if (m.length) return { i, col: m[m.length - 1] };
      }
      return null;
    }
    for (let i = Math.max(0, start.i); i < dl.length; i++) {
      const m = scan(i).filter((c) => i > start.i || c > start.col);
      if (m.length) return { i, col: m[0] };
    }
    return null;
  }

  showMatch(hit, len) {
    const line = this.lines[hit.i];
    const v = this.vindex(line);
    if (v < this.top || v >= this.top + this.page) this.top = Math.max(0, v - 1);
    if (hit.col < this.left || hit.col + len > this.left + this.W) this.left = Math.max(0, Math.min(hit.col, Math.max(0, this.maxWidth - this.W)));
    this.cur = { id: line.id, col: hit.col };
  }

  find(text, ev, cmd, again = false) {
    const o = typeof text === 'string' ? this.parseFind(text) : text;
    if (o.str === null || o.str === '') { this.err('Enter a FIND string', 'Type FIND followed by the text to find, for example F PERFORM.'); this.keep(cmd); return; }
    this.lastFind = { ...o, dir: o.dir === 'ALL' || o.dir === 'FIRST' ? 'NEXT' : o.dir === 'LAST' ? 'PREV' : o.dir };
    const q = `'${o.str}'`.toUpperCase();
    let hit = this.locateMatch(o, ev, { wrapFrom: again && this.wrap ? { i: o.dir === 'PREV' ? this.lines.length - 1 : 0, col: o.dir === 'PREV' ? Infinity : -1 } : null });
    this.wrap = false;
    if (o.dir === 'ALL') {
      let count = 0, lines = 0;
      for (const l of this.dataLines()) { const m = this.matches(l.t, o); if (m.length) { count += m.length; lines++; } }
      if (!count) { this.err(`No ${q} found`, `${q} was not found in the data.`); return; }
      this.showMatch(hit, o.str.length);
      this.msg(`${q} - ${count} found`, `${q} was found ${count} time(s) on ${lines} line(s).`);
      return;
    }
    if (!hit) {
      if (o.dir === 'NEXT' || o.dir === 'PREV') {
        this.wrap = true;
        this.err(`No ${q} found`, `*${o.dir === 'PREV' ? 'Top' : 'Bottom'} of data reached* - ${q} not found. Press F5 (RFIND) to continue from the ${o.dir === 'PREV' ? 'bottom' : 'top'}.`);
      } else this.err(`No ${q} found`, `${q} was not found in the data.`);
      return;
    }
    this.showMatch(hit, o.str.length);
    this.msg(`CHARS ${q} found`);
  }

  rfind(ev) {
    if (!this.lastFind) { this.err('No previous FIND', 'Use FIND before RFIND (F5).'); return; }
    this.find({ ...this.lastFind }, ev, '', true);
  }

  change(text, ev, cmd) {
    const o = this.parseFind(text);
    if (o.str === null || o.repl === undefined) { this.err('Incomplete CHANGE', "Use CHANGE old new [ALL], for example C 'WS-A' 'WS-B' ALL."); this.keep(cmd); return; }
    this.lastChange = { ...o, dir: o.dir === 'ALL' || o.dir === 'FIRST' ? 'NEXT' : o.dir === 'LAST' ? 'PREV' : o.dir };
    this.lastFind = { ...this.lastChange };
    const q = `'${o.str}'`.toUpperCase();
    if (o.dir === 'ALL') {
      let count = 0, errs = 0, first = null;
      for (const l of this.dataLines()) {
        const m = this.matches(l.t, o);
        if (!m.length) continue;
        let t = l.t;
        for (let k = m.length - 1; k >= 0; k--) t = t.slice(0, m[k]) + o.repl + t.slice(m[k] + o.str.length);
        if (this.lrecl && this.entry.recfm?.startsWith('F') && t.replace(/\s+$/, '').length > this.lrecl) { l.flag = 'err'; errs++; continue; }
        l.t = t.replace(/\s+$/, '');
        l.flag = 'chg';
        count += m.length;
        if (!first) first = l;
      }
      if (!count && !errs) { this.err(`No ${q} found`, `${q} was not found in the data.`); return; }
      this.changed = true;
      if (first) { this.ensureVisible(first); this.cur = { id: first.id, col: 0 }; }
      this.msg(`CHARS ${q} changed`, `${count} occurrence(s) of ${q} changed${errs ? `; ${errs} line(s) not changed because the data would not fit (==ERR>)` : ''}.`, errs > 0);
      return;
    }
    const hit = this.locateMatch(o, ev);
    if (!hit) { this.wrap = true; this.err(`No ${q} found`, `*Bottom of data reached* - ${q} not found.`); return; }
    this.applyChange(hit, o);
    this.msg(`CHARS ${q} changed`);
  }

  applyChange(hit, o) {
    const l = this.lines[hit.i];
    let t = l.t.slice(0, hit.col) + o.repl + l.t.slice(hit.col + o.str.length);
    if (this.lrecl && this.entry.recfm?.startsWith('F') && t.replace(/\s+$/, '').length > this.lrecl) { l.flag = 'err'; this.err('Data truncation', 'The change would push data past the record length.'); return; }
    l.t = t.replace(/\s+$/, '');
    l.flag = 'chg';
    this.changed = true;
    this.showMatch({ i: hit.i, col: hit.col + o.repl.length - 1 }, 1);
  }

  rchange(ev) {
    if (!this.lastChange) { this.err('No previous CHANGE', 'Use CHANGE before RCHANGE (F6).'); return; }
    const o = this.lastChange;
    // if the cursor sits on a match, change that one; otherwise change the next
    const f = ev?.cursor?.field;
    let hit = null;
    if (f?.startsWith('t:')) {
      const line = this.lines.find((l) => l.id === Number(f.slice(2)));
      const col = this.left + ev.cursor.offset;
      if (line) {
        const ms = this.matches(line.t, o);
        const m = ms.find((c) => col >= c && col < c + o.str.length);
        if (m !== undefined) hit = { i: this.lines.indexOf(line), col: m };
      }
    }
    if (!hit) hit = this.locateMatch(o, ev);
    if (!hit) { this.err(`No '${o.str}' found`.toUpperCase(), '*Bottom of data reached*'); return; }
    this.applyChange(hit, o);
    this.msg(`CHARS '${o.str}' changed`.toUpperCase());
  }

  // ------------------------------------------------------------------ save / exit
  records() { return this.dataLines().map((l) => l.t); }

  save() {
    try {
      this.sys.catalog.write(this.dsn, this.member, this.records(), { user: this.user });
    } catch (e) {
      if (e instanceof CatalogError) { this.err('Save failed', e.message); return false; }
      throw e;
    }
    this.changed = false;
    this.isNew = false;
    const st = this.member && this.sys.catalog.get(this.dsn)?.members?.[this.member];
    if (st) this.vvmm = `${String(st.vv).padStart(2, '0')}.${String(st.mm).padStart(2, '0')}`;
    this.msg(this.member ? `Member ${this.member} saved` : 'Data set saved', `${this.records().length} lines written to ${this.name}.`);
    return true;
  }

  end(toPrimary = false) {
    let result = this.mode === 'EDIT' ? 'Edited' : this.mode === 'VIEW' ? 'Viewed' : 'Browsed';
    if (this.mode === 'EDIT' && (this.changed || this.isNew)) {
      if (this.isNew && !this.records().some((r) => r.trim())) {
        result = '';
        this.ses.pop();
        this.ses.setMsg('Member not saved', 'The new member was empty, so it was not created.');
        this.onExit?.('');
        return;
      }
      if (!this.save()) return;
      result = 'Saved';
    } else if (this.mode === 'VIEW' && this.changed) {
      this.ses.setMsg('Changes not saved', 'VIEW mode does not save changes. Use EDIT (option 2) to change data.');
    }
    const msgKeep = [this.ses.short, this.ses.long, this.ses.alarm];
    this.ses.pop();
    if (msgKeep[0]) this.ses.setMsg(...msgKeep);
    this.onExit?.(result);
    if (toPrimary) this.ses.toPrimary();
  }

  onReturn(jump = false) {
    this.end(!jump);
    return true;
  }

  cancel() {
    this.ses.pop();
    if (this.changed) this.ses.setMsg('Edit cancelled', 'Changes were discarded.');
    this.onExit?.('');
  }
}

/** Open EDIT/VIEW/BROWSE for a data set or member, or return an error string. */
export function openEditor(ses, { dsn, member, mode = 'EDIT', onExit, allowNew = true }) {
  const cat = ses.sys.catalog;
  const e = cat.get(dsn);
  if (!e) return { error: ['Data set not cataloged', `'${dsn}' was not found in catalog.`] };
  if (e.dsorg === 'PO' && !member) return { error: ['Member name required', `${dsn} is a library; give a member name or pick one from the list.`] };
  let records = [];
  let isNew = false;
  if (member) {
    if (!/^[A-Z#@$][A-Z0-9#@$]{0,7}$/.test(member)) return { error: ['Invalid member name', `"${member}" is not a valid member name.`] };
    if (cat.hasMember(dsn, member)) records = cat.read(dsn, member);
    else if (mode === 'EDIT' && allowNew) isNew = true;
    else return { error: ['Member not found', `Member ${member} is not in ${dsn}.`] };
  } else records = cat.read(dsn);
  if (e.recfm === 'U' && mode === 'EDIT') mode = 'VIEW';
  const p = new EditPanel(ses, { dsn, member, mode, records, entry: e, isNew, onExit });
  if (e.recfm === 'U') ses.setMsg('Load module', 'RECFM=U load module shown read-only. It holds the compiled program, not source.');
  return { panel: p };
}
