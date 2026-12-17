// Drive an ISPF session without a browser: type into named fields, press keys, read the screen.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSystem } from '../src/system.js';
import { SessionManager } from '../src/ispf/session.js';

export function tempSystem() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-'));
  const sys = createSystem(dir);
  return { sys, dir, cleanup: () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } } };
}

export class Terminal {
  constructor(sys, opts) {
    this.mgr = new SessionManager(sys);
    this.ses = this.mgr.create(opts);
    this.scr = this.ses.screen();
  }
  /** Plain text of the screen, one string per row. */
  rows() {
    const g = Array.from({ length: this.scr.rows }, () => Array(this.scr.cols).fill(' '));
    for (const f of this.scr.fields) {
      const t = f.hidden ? '' : f.text;
      for (let i = 0; i < t.length && f.c + i < this.scr.cols; i++) g[f.r][f.c + i] = t[i];
    }
    return g.map((r) => r.join('').replace(/\s+$/, ''));
  }
  text() { return this.rows().join('\n'); }
  field(name) { return this.scr.fields.find((f) => !f.prot && this.ses.current.fields[f.id].name === name); }
  fieldsLike(prefix) { return this.scr.fields.filter((f) => !f.prot && this.ses.current.fields[f.id].name.startsWith(prefix)); }
  nameOf(f) { return this.ses.current.fields[f.id].name; }
  /** send(key, { fieldName: text }, cursor) */
  send(aid = 'ENTER', values = {}, cursor = null) {
    const fields = {};
    for (const [name, v] of Object.entries(values)) {
      const f = this.field(name);
      if (!f) throw new Error(`no field ${name} on screen:\n${this.text()}`);
      fields[f.id] = v;
    }
    this.scr = this.ses.handle({ aid, fields, cursor: cursor || this.scr.cursor, seq: this.scr.seq });
    return this;
  }
  cmd(text, aid = 'ENTER') { return this.send(aid, { cmd: text }); }
  enter() { return this.send('ENTER'); }
  pf(n) { return this.send('PF' + n); }
  has(s) { return this.text().includes(s); }
  close() { this.mgr.close(); }
}

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
