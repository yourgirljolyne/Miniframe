// 3270-style screen builder and the base class for ISPF panels.
import { printable } from '../util.js';

export class Screen {
  constructor(rows, cols) {
    this.rows = rows;
    this.cols = cols;
    this.fields = [];
    this.cursorAt = null;
    this.byName = new Map();
    this.alarm = false;
  }

  /** Protected text. */
  text(r, c, s, color = 'green', opts = {}) {
    if (r < 0 || r >= this.rows || c >= this.cols) return this;
    let str = printable(String(s ?? ''));
    if (c < 0) { str = str.slice(-c); c = 0; }
    str = str.slice(0, this.cols - c);
    if (!str.length) return this;
    this.fields.push({ r, c, len: str.length, text: str, prot: true, color, hl: opts.hl || '', colors: opts.colors });
    return this;
  }

  /** Unprotected input field. */
  input(r, c, len, name, value = '', opts = {}) {
    if (r < 0 || r >= this.rows) return this;
    len = Math.max(0, Math.min(len, this.cols - c));
    if (!len) return this;
    const f = {
      r, c, len, text: printable(String(value ?? '')).slice(0, len).replace(/\s+$/, ''), prot: false,
      color: opts.color || 'turquoise', hl: opts.hl ?? 'underline', name,
    };
    if (opts.hidden) f.hidden = true;
    if (opts.upper) f.upper = true;
    if (opts.numeric) f.numeric = true;
    if (opts.colors) f.colors = opts.colors;
    if (opts.prefix) f.prefix = true;
    if (opts.keep) f.text = printable(String(value ?? '')).slice(0, len);
    this.byName.set(name, this.fields.length);
    this.fields.push(f);
    return this;
  }

  cursor(nameOrRow, col) {
    if (typeof nameOrRow === 'string') {
      const i = this.byName.get(nameOrRow);
      if (i !== undefined) this.cursorAt = { r: this.fields[i].r, c: this.fields[i].c + (col || 0) };
    } else this.cursorAt = { r: nameOrRow, c: col };
    return this;
  }

  /** Text centred on a row. */
  center(r, s, color = 'blue') { return this.text(r, Math.max(0, Math.floor((this.cols - s.length) / 2)), s, color); }

  json() {
    let cursor = this.cursorAt;
    if (!cursor) {
      const first = this.fields.find((f) => !f.prot);
      cursor = first ? { r: first.r, c: first.c } : { r: 0, c: 0 };
    }
    return {
      rows: this.rows,
      cols: this.cols,
      cursor,
      alarm: this.alarm,
      fields: this.fields.map((f, id) => {
        const o = { id, r: f.r, c: f.c, len: f.len, text: f.text, prot: f.prot, color: f.color };
        if (f.hl) o.hl = f.hl;
        for (const k of ['hidden', 'upper', 'numeric', 'colors', 'prefix']) if (f[k]) o[k] = f[k];
        return o;
      }),
    };
  }

  nameOf(id) { const f = this.fields[id]; return f && !f.prot ? f.name : null; }
}

/** Base panel with ISPF conventions: title row, command line, messages, PF keys. */
export class Panel {
  constructor(ses) {
    this.ses = ses;
    this.values = { cmd: '' };
  }

  /** A modified input field arrives. */
  setField(name, v) { this.values[name] = v; }

  /** Put a command back on the command line (after an error). */
  keep(cmd) { this.values.cmd = cmd; }

  /** Rows available for list/data lines between `first` and the PF key line. */
  bodyEnd() { return this.ses.profile.pfshow ? this.rows - 1 : this.rows; }

  get sys() { return this.ses.sys; }
  get user() { return this.ses.user; }
  get rows() { return this.ses.rows; }
  get cols() { return this.ses.cols; }

  /** Row 0: title centred, short message at the right edge. */
  header(s, title, right = '', left = '') {
    if (left) s.text(0, 0, left, 'blue');
    s.center(0, title, 'blue');
    const short = this.ses.short;
    if (short) s.text(0, this.cols - short.length, short, this.ses.alarm ? 'red' : 'white');
    else if (right) s.text(0, this.cols - right.length, right, 'blue');
  }

  /** Command (or Option) line with optional Scroll field. Returns the next free row. */
  commandLine(s, row = 1, { label = 'Command ===>', scroll = null, value = '' } = {}) {
    s.text(row, 0, label, 'green');
    const start = label.length + 1;
    const scrollW = scroll !== null ? 16 : 0;
    s.input(row, start, this.cols - start - scrollW - 1, 'cmd', value, { color: 'turquoise', hl: '' });
    if (scroll !== null) {
      s.text(row, this.cols - 16, 'Scroll ===>', 'green');
      s.input(row, this.cols - 4, 4, 'scroll', scroll, { color: 'turquoise', hl: '', upper: true });
    }
    if (this.ses.long) {
      s.text(row + 1, 0, this.ses.long.padEnd(this.cols - 1).slice(0, this.cols - 1), 'white', { hl: 'reverse' });
    }
    return row + 1;
  }

  pfKeys(s, keys = ' F1=Help    F3=Exit    F4=Return  F7=Backward  F8=Forward  F12=Cancel') {
    if (this.ses.profile.pfshow) s.text(this.rows - 1, 0, keys, 'blue');
  }

  msg(short, long = '', alarm = false) { this.ses.setMsg(short, long, alarm); }
  err(short, long = '') { this.ses.setMsg(short, long, true); }

  /** Override in panels: draw into s. */
  render(s) { this.header(s, this.constructor.name); }

  /** Override in panels: react to input. */
  input() {}
}

/** Scroll amount helper shared by list panels. */
export function scrollAmount(scroll, page, cursorRow, firstDataRow, cmd) {
  if (/^M(AX)?$/i.test(cmd || '')) return Infinity;
  const v = String(scroll || 'PAGE').trim().toUpperCase();
  if (/^\d+$/.test(v)) return Number(v);
  if (v.startsWith('H')) return Math.max(1, Math.floor(page / 2));
  if (v.startsWith('D')) return Math.max(1, page - 1);
  if (v.startsWith('C') && cursorRow !== undefined && cursorRow >= firstDataRow && cursorRow < firstDataRow + page) {
    return Math.max(1, cursorRow - firstDataRow);
  }
  return page;
}
