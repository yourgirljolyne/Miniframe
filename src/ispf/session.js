// One terminal session: a stack of panels, ISPF messages, and the 3270 AID round trip.
import crypto from 'node:crypto';
import { Screen } from './screen.js';
import { TsoSession } from '../tso/commands.js';
import { LogonPanel } from './panels/logon.js';
import { LineModePanel } from './panels/linemode.js';
import { PrimaryMenu, selectOption } from './panels/menu.js';
import { TutorialPanel } from './panels/misc.js';

const PF = {
  1: 'HELP', 2: 'SPLIT', 3: 'END', 4: 'RETURN', 5: 'RFIND', 6: 'RCHANGE',
  7: 'UP', 8: 'DOWN', 9: 'SWAP', 10: 'LEFT', 11: 'RIGHT', 12: 'CANCEL',
};

export const SIZES = { 24: [24, 80], 32: [32, 80], 43: [43, 80], 27: [27, 132] };

export class Session {
  constructor(sys, { rows = 24 } = {}) {
    this.sys = sys;
    this.id = crypto.randomBytes(16).toString('hex');
    this.rows = SIZES[rows] ? SIZES[rows][0] : 24;
    this.cols = SIZES[rows] ? SIZES[rows][1] : 80;
    this.user = null;
    this.tsu = null;
    this.stack = [];
    this.short = '';
    this.long = '';
    this.alarm = false;
    this.lastShort = '';
    this.lastLong = '';
    this.seq = 0;
    this.current = null;
    this.action = null;
    this.lastUsed = Date.now();
    this.logonAt = null;
    this.profile = { theme: 'classic', pfshow: true, hilite: true, prefix: null, rows: this.rows };
    this.push(new LogonPanel(this));
  }

  // ---------------------------------------------------------------- stack
  get top() { return this.stack[this.stack.length - 1]; }
  push(p) { this.stack.push(p); p.onShow?.(); return p; }
  pop() {
    const p = this.stack.pop();
    p?.onClose?.();
    if (!this.stack.length) this.push(this.user ? new PrimaryMenu(this) : new LogonPanel(this));
    else this.top.onShow?.();
    return p;
  }
  /** Close panels down to (but not including) the first one matching pred. */
  popTo(pred) {
    while (this.stack.length > 1 && !pred(this.top)) this.pop();
  }
  replace(p) { this.stack.pop()?.onClose?.(); return this.push(p); }
  toPrimary() { this.popTo((p) => p instanceof PrimaryMenu); }

  setMsg(short, long = '', alarm = false) {
    this.short = short || '';
    this.long = long || '';
    this.alarm = alarm;
    if (short || long) { this.lastShort = this.short; this.lastLong = this.long; }
  }

  // ---------------------------------------------------------------- logon
  logon(user) {
    this.user = user;
    this.logonAt = new Date();
    this.tsu = 'TSU' + String(Math.floor(Math.random() * 90000) + 10000);
    this.sys.ensureUser(user);
    this.tso = new TsoSession(this.sys, user, { prefix: this.profile.prefix ?? user, started: this.logonAt });
    this.sys.jes.log(`IEF125I ${user} - LOGGED ON - TIME=${this.logonAt.toTimeString().slice(0, 8).replace(/:/g, '.')}`, 'TSO');
  }

  logoff() {
    if (this.user) this.sys.jes.log(`IEF126I ${this.user} - LOGGED OFF`, 'TSO');
    this.user = null;
    this.tso = null;
    this.stack = [];
    this.push(new LogonPanel(this));
  }

  get prefix() { return this.tso ? this.tso.prefix : this.user; }

  /** Run a TSO command and show its line-mode output. */
  runTso(line, { thenPop = true } = {}) {
    const verb = line.trim().split(/\s+/)[0].toUpperCase();
    if (verb === 'LOGOFF') {
      const user = this.user;
      this.logoff();
      this.top.farewell = `IKJ56470I ${user} LOGGED OFF TSO AT ${new Date().toTimeString().slice(0, 8)}`;
      return { lines: [], rc: 0 };
    }
    if (verb === 'ISPF' || verb === 'ISPSTART') {
      this.setMsg('ISPF is active', 'ISPF is already running in this session.');
      return { lines: [], rc: 0 };
    }
    const r = this.tso.run(line);
    this.push(new LineModePanel(this, r.lines.length ? r.lines : [], { thenPop }));
    return r;
  }

  // ---------------------------------------------------------------- render
  screen() {
    const s = new Screen(this.rows, this.cols);
    try {
      this.top.render(s);
    } catch (e) {
      console.error('panel render failed', e);
      s.fields = [];
      s.text(0, 0, `ISPF DIALOG ERROR - ${e.message}`.slice(0, this.cols), 'red');
      s.text(2, 0, 'Press ENTER to return to the previous panel.', 'white');
      this.stack.pop();
      if (!this.stack.length) this.push(new LogonPanel(this));
    }
    if (this.alarm) s.alarm = true;
    this.current = s;
    this.seq++;
    const out = {
      ...s.json(),
      seq: this.seq,
      session: this.id,
      user: this.user,
      tsu: this.tsu,
      theme: this.profile.theme,
      locked: false,
    };
    if (this.action) { out.action = this.action; this.action = null; }
    // messages are shown once
    this.short = '';
    this.long = '';
    this.alarm = false;
    return out;
  }

  // ---------------------------------------------------------------- input
  /**
   * Handle an attention: aid is ENTER, PF1..PF24, PA1, PA2, CLEAR.
   * fields maps screen field ids to their new text (only modified fields).
   */
  handle({ aid = 'ENTER', fields = {}, cursor = null, seq = null } = {}) {
    this.lastUsed = Date.now();
    const top = this.top;
    const scr = this.current;
    if (seq !== null && seq !== this.seq) {
      this.setMsg('Screen out of date', 'The screen was redisplayed because it was out of date. Re-enter your input.', true);
      return this.screen();
    }
    if (aid === 'CLEAR' || aid === 'PA2') return this.screen();

    // Apply modified field values.
    const values = {};
    if (scr) {
      for (const [id, text] of Object.entries(fields)) {
        const f = scr.fields[Number(id)];
        if (!f || f.prot) continue;
        let v = String(text ?? '').replace(/[\x00-\x1f]/g, ' ');
        if (f.upper) v = v.toUpperCase();
        values[f.name] = v.slice(0, f.len);
      }
    }
    const cur = cursor && scr ? this.locate(scr, cursor) : null;

    let key = null;
    const pf = /^PF(\d+)$/.exec(aid);
    if (pf) key = PF[((Number(pf[1]) - 1) % 12) + 1];
    if (aid === 'PA1') key = 'ATTN';

    try {
      for (const [name, v] of Object.entries(values)) top.setField(name, v);
      let cmd = '';
      if (top.values && 'cmd' in top.values) { cmd = String(top.values.cmd || '').trim(); top.values.cmd = ''; }
      const ev = { key, cmd, cursor: cur, values, aid };
      if (!this.global(ev, top)) top.input(ev);
    } catch (e) {
      console.error('panel input failed', e);
      this.setMsg('Dialog error', String(e.message).slice(0, 200), true);
    }

    if (this.user && !(this.top instanceof LineModePanel) && !(this.top instanceof LogonPanel)) {
      const notes = this.sys.jes.takeNotes(this.user);
      if (notes.length) this.push(new LineModePanel(this, notes, { thenPop: true }));
    }
    return this.screen();
  }

  /** Where the cursor is: row/col plus the field under it. */
  locate(scr, { r, c }) {
    r = Math.max(0, Math.min(scr.rows - 1, Number(r) || 0));
    c = Math.max(0, Math.min(scr.cols - 1, Number(c) || 0));
    const f = scr.fields.find((x) => x.r === r && c >= x.c && c < x.c + x.len && !x.prot)
      || scr.fields.find((x) => x.r === r && c >= x.c && c < x.c + x.len);
    return { r, c, field: f && !f.prot ? f.name : null, offset: f ? c - f.c : 0 };
  }

  /** ISPF-wide commands: =x jump, TSO cmd, HELP, SPLIT, RETURN, SDSF. */
  global(ev, top) {
    if (!this.user || top.modal) return false;
    const { key } = ev;
    const cmd = ev.cmd;
    const up = cmd.toUpperCase();
    if (key === 'HELP' && !cmd) {
      if (this.lastShort && !this.lastLong.startsWith('~')) {
        this.long = this.lastLong || this.lastShort;
        this.lastLong = '~' + this.lastLong;
        return true;
      }
      this.push(new TutorialPanel(this, top.helpTopic || 'index'));
      return true;
    }
    if (key === 'SPLIT' || key === 'SWAP') {
      this.setMsg('Not supported', 'Split screen is not available in this terminal.', true);
      return true;
    }
    if (key === 'RETURN' && !cmd) {
      if (top.onReturn) return top.onReturn() !== false;
      this.toPrimary();
      return true;
    }
    if (up.startsWith('=')) {
      const path = up.slice(1).trim();
      if (path === 'X' || path === 'XALL') { this.toPrimary(); this.top.input({ cmd: 'X', key: null, values: {} }); return true; }
      if (top.onReturn) top.onReturn(true);
      this.toPrimary();
      if (path) {
        const p = selectOption(this, path);
        if (p) this.push(p);
      }
      return true;
    }
    if (/^TSO(\s|$)/.test(up)) {
      const line = cmd.slice(3).trim();
      if (!line) { this.setMsg('Enter a TSO command', 'Type TSO followed by a TSO command, for example TSO LISTCAT.', true); return true; }
      this.runTso(line);
      return true;
    }
    if (/^SDSF(\s|$)/.test(up) && !top.isSdsf) {
      const p = selectOption(this, 'S');
      this.push(p);
      const sub = up.slice(4).trim();
      if (sub) p.input({ cmd: sub, key: null, values: {} });
      return true;
    }
    return false;
  }
}

/** All sessions, with idle expiry. */
export class SessionManager {
  constructor(sys, { idleMs = 4 * 3600 * 1000 } = {}) {
    this.sys = sys;
    this.sessions = new Map();
    this.idleMs = idleMs;
    sys.tsoUsers = () => [...this.sessions.values()].filter((s) => s.user).map((s) => ({ user: s.user, tsu: s.tsu, since: s.logonAt }));
    this.timer = setInterval(() => this.sweep(), 60000);
    this.timer.unref?.();
  }
  create(opts) {
    const s = new Session(this.sys, opts);
    this.sessions.set(s.id, s);
    return s;
  }
  get(id) { return this.sessions.get(id) || null; }
  sweep() {
    const now = Date.now();
    for (const [id, s] of this.sessions) if (now - s.lastUsed > this.idleMs) { s.logoff(); this.sessions.delete(id); }
  }
  close() { clearInterval(this.timer); }
}
