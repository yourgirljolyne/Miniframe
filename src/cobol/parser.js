// COBOL parser: turns tokens into a serializable program (data layout + procedure AST).
import { analyzePic } from './picture.js';

export class ParseError extends Error {
  constructor(msg, line, sev = 'S') { super(msg); this.line = line; this.sev = sev; }
}

const VERBS = new Set([
  'ACCEPT', 'ADD', 'ALTER', 'CALL', 'CANCEL', 'CLOSE', 'COMPUTE', 'CONTINUE', 'DELETE', 'DISPLAY',
  'DIVIDE', 'ENTRY', 'EVALUATE', 'EXIT', 'GO', 'GOBACK', 'IF', 'INITIALIZE', 'INSPECT', 'MERGE',
  'MOVE', 'MULTIPLY', 'NEXT', 'OPEN', 'PERFORM', 'READ', 'RELEASE', 'RETURN', 'REWRITE', 'SEARCH',
  'SET', 'SORT', 'START', 'STOP', 'STRING', 'SUBTRACT', 'UNSTRING', 'WRITE',
]);
const FIGS = {
  SPACE: 'SPACE', SPACES: 'SPACE', ZERO: 'ZERO', ZEROS: 'ZERO', ZEROES: 'ZERO',
  'HIGH-VALUE': 'HIGH', 'HIGH-VALUES': 'HIGH', 'LOW-VALUE': 'LOW', 'LOW-VALUES': 'LOW',
  QUOTE: 'QUOTE', QUOTES: 'QUOTE', NULL: 'LOW', NULLS: 'LOW',
};
const USAGES = {
  COMP: 'COMP', COMPUTATIONAL: 'COMP', 'COMP-1': 'COMP-1', 'COMP-2': 'COMP-2', 'COMP-3': 'COMP-3',
  'COMPUTATIONAL-3': 'COMP-3', 'COMP-4': 'COMP', 'COMPUTATIONAL-4': 'COMP', 'COMP-5': 'COMP-5',
  'COMPUTATIONAL-5': 'COMP-5', BINARY: 'COMP', 'PACKED-DECIMAL': 'COMP-3', DISPLAY: 'DISPLAY',
  INDEX: 'INDEX', POINTER: 'POINTER', 'COMPUTATIONAL-1': 'COMP-1', 'COMPUTATIONAL-2': 'COMP-2',
};
const NEGATE = { '=': '<>', '<>': '=', '>': '<=', '<': '>=', '>=': '<', '<=': '>' };

export class CobolParser {
  constructor(tokens, diags) {
    this.t = tokens;
    this.p = 0;
    this.diags = diags;
    this.items = [];
    this.names = new Map();
    this.files = {};
    this.cursors = {};
    this.whenever = { err: null, nf: null };
    this.procRefs = [];
    this.lastRel = null;
    this.stats = { data: 0, proc: 0 };
  }

  // ---------------------------------------------------------------- token helpers
  peek(k = 0) { return this.t[Math.min(this.p + k, this.t.length - 1)]; }
  next() { const t = this.peek(); if (this.p < this.t.length - 1) this.p++; return t; }
  isW(...ws) { const t = this.peek(); return t.t === 'W' && (ws.length === 0 || ws.includes(t.v)); }
  isWAt(k, ...ws) { const t = this.peek(k); return t.t === 'W' && ws.includes(t.v); }
  isP(v) { const t = this.peek(); return t.t === 'P' && t.v === v; }
  acceptW(...ws) { if (this.isW(...ws)) return this.next().v; return null; }
  acceptP(v) { if (this.isP(v)) { this.next(); return true; } return false; }
  expectW(...ws) {
    const v = this.acceptW(...ws);
    if (!v) this.fail(`Expected "${ws.join('" or "')}", but found "${this.peek().v || 'end of source'}".`);
    return v;
  }
  expectP(v) { if (!this.acceptP(v)) this.fail(`Expected "${v}", but found "${this.peek().v || 'end of source'}".`); }
  fail(msg, sev = 'S') { throw new ParseError(msg, this.peek().line, sev); }
  diag(line, sev, msg) { this.diags.push({ line, sev, msg }); }
  atEnd() { return this.peek().t === 'EOF'; }
  skipToPeriod() { while (!this.atEnd() && !this.isP('.')) this.next(); this.acceptP('.'); }
  isDivision(name) { return this.isW(name) && this.isWAt(1, 'DIVISION'); }
  isDataName(v) { return this.names.has(v); }

  // ---------------------------------------------------------------- program
  parseProgram() {
    if (this.acceptW('IDENTIFICATION', 'ID')) { this.expectW('DIVISION'); this.acceptP('.'); }
    else this.diag(this.peek().line, 'E', 'IDENTIFICATION DIVISION header was missing. Assumed present.');
    this.expectW('PROGRAM-ID');
    this.acceptP('.');
    const idTok = this.next();
    this.programId = String(idTok.v).toUpperCase().slice(0, 8).replace(/-/g, '');
    this.skipToPeriod();
    while (!this.atEnd() && !this.isDivision('ENVIRONMENT') && !this.isDivision('DATA') && !this.isDivision('PROCEDURE')) this.next();
    if (this.isDivision('ENVIRONMENT')) this.parseEnvironment();
    if (this.isDivision('DATA')) this.parseData();
    this.finishData();
    if (this.isDivision('PROCEDURE')) this.parseProcedure();
    else this.diag(this.peek().line, 'S', 'PROCEDURE DIVISION was not found.');
    this.resolveProcRefs();
    return this.build();
  }

  // ---------------------------------------------------------------- environment division
  parseEnvironment() {
    this.next(); this.next(); this.acceptP('.');
    while (!this.atEnd() && !this.isDivision('DATA') && !this.isDivision('PROCEDURE')) {
      if (this.acceptW('FILE-CONTROL')) {
        this.acceptP('.');
        while (this.isW('SELECT')) {
          try { this.parseSelect(); } catch (e) { this.recover(e); }
        }
      } else this.next();
    }
  }

  parseSelect() {
    const line = this.next().line;
    this.acceptW('OPTIONAL');
    const name = this.next().v;
    this.expectW('ASSIGN');
    this.acceptW('TO');
    const a = this.next();
    let dd = String(a.v).toUpperCase();
    const m = /^(?:UT|DA|S|AS)-(?:[A-Z0-9]+-)?([A-Z0-9#@$]+)$/.exec(dd);
    if (m) dd = m[1];
    const f = { name, dd: dd.slice(0, 8), org: 'SEQUENTIAL', status: null, line, records: [] };
    while (!this.atEnd() && !this.isP('.')) {
      if (this.acceptW('ORGANIZATION')) {
        this.acceptW('IS'); this.acceptW('LINE', 'RECORD');
        f.org = this.next().v;
        if (f.org !== 'SEQUENTIAL') this.diag(line, 'W', `ORGANIZATION ${f.org} is not supported; the file is treated as SEQUENTIAL.`);
      } else if (this.acceptW('FILE')) {
        this.expectW('STATUS'); this.acceptW('IS'); f.statusName = this.next().v;
      } else if (this.acceptW('STATUS')) {
        this.acceptW('IS'); f.statusName = this.next().v;
      } else this.next();
    }
    this.acceptP('.');
    this.files[name] = f;
  }

  // ---------------------------------------------------------------- data division
  parseData() {
    this.next(); this.next(); this.acceptP('.');
    let section = 'WS';
    let fd = null;
    this.stack = [];
    while (!this.atEnd() && !this.isDivision('PROCEDURE')) {
      try {
        if (this.isW('FILE') && this.isWAt(1, 'SECTION')) { this.next(); this.next(); this.acceptP('.'); section = 'FS'; continue; }
        if (this.isW('WORKING-STORAGE', 'LOCAL-STORAGE') && this.isWAt(1, 'SECTION')) { this.next(); this.next(); this.acceptP('.'); section = 'WS'; fd = null; continue; }
        if (this.isW('LINKAGE') && this.isWAt(1, 'SECTION')) { this.next(); this.next(); this.acceptP('.'); section = 'LK'; fd = null; continue; }
        if (this.isW('FD', 'SD')) {
          this.next();
          const name = this.next().v;
          fd = this.files[name];
          if (!fd) { this.diag(this.peek().line, 'S', `"${name}" has an FD but no SELECT clause.`); fd = this.files[name] = { name, dd: name.slice(0, 8), records: [], org: 'SEQUENTIAL' }; }
          this.skipToPeriod();
          continue;
        }
        const t = this.peek();
        if (t.t === 'N') { this.parseDataEntry(section, fd); continue; }
        if (t.t === 'SQL') { this.next(); this.dataSql(t); this.acceptP('.'); continue; }
        this.fail(`"${t.v}" was found in the DATA DIVISION where a level number was expected.`);
      } catch (e) { this.recover(e); }
    }
  }

  dataSql(t) {
    const s = t.v.replace(/\s+/g, ' ').trim();
    let m;
    if ((m = /^DECLARE\s+([A-Z0-9_-]+)\s+(?:INSENSITIVE\s+|SENSITIVE\s+STATIC\s+|SCROLL\s+)*CURSOR\s+(?:WITH\s+(?:HOLD|RETURN)\s+)*FOR\s+(.*)$/is.exec(s))) {
      this.pendingCursors = this.pendingCursors || [];
      this.pendingCursors.push({ name: m[1].toUpperCase(), text: m[2], line: t.line });
    }
    // BEGIN/END DECLARE SECTION and DECLARE TABLE need no action.
  }

  parseDataEntry(section, fd) {
    const lvTok = this.next();
    const level = Number(lvTok.v);
    const line = lvTok.line;
    let name = 'FILLER';
    if (this.isW() && !this.isClauseWord(this.peek().v)) name = this.next().v;
    const it = {
      name, level, line, section, parent: -1, children: [], conds: [],
      usage: 'DISPLAY', occurs: 0, value: null, redefinesName: null, pic: null,
    };
    if (level === 66) { this.diag(line, 'W', 'RENAMES (level 66) is not supported and was ignored.'); this.skipToPeriod(); return; }
    while (!this.atEnd() && !this.isP('.')) {
      const t = this.peek();
      if (t.t === 'PIC') { this.next(); continue; }
      if (t.t !== 'W') { this.fail(`Unexpected "${t.v}" in data description entry for "${name}".`); }
      const w = this.next().v;
      if (w === 'PIC' || w === 'PICTURE') {
        const p = this.next();
        if (p.t !== 'PIC') this.fail('A PICTURE string was expected.');
        it.pic = p.v;
      } else if (w === 'REDEFINES') {
        it.redefinesName = this.next().v;
      } else if (w === 'USAGE') {
        this.acceptW('IS');
        it.usage = USAGES[this.next().v] || 'DISPLAY';
      } else if (USAGES[w]) {
        it.usage = USAGES[w];
      } else if (w === 'OCCURS') {
        it.occurs = Number(this.next().v);
        if (this.acceptW('TO')) it.occurs = Number(this.next().v);
        this.acceptW('TIMES');
        if (this.acceptW('DEPENDING')) { this.acceptW('ON'); it.dependingName = this.next().v; }
        while (this.isW('ASCENDING', 'DESCENDING')) {
          this.next(); this.acceptW('KEY'); this.acceptW('IS');
          while (this.isW() && !this.isClauseWord(this.peek().v)) this.next();
        }
        if (this.acceptW('INDEXED')) {
          this.acceptW('BY');
          it.indexNames = [];
          while (this.isW() && !this.isClauseWord(this.peek().v)) it.indexNames.push(this.next().v);
        }
      } else if (w === 'VALUE' || w === 'VALUES') {
        this.acceptW('IS', 'ARE');
        if (level === 88) {
          while (this.peek().t !== 'P' && !this.atEnd()) {
            const lo = this.parseLiteral();
            let hi = null;
            if (this.acceptW('THRU', 'THROUGH')) hi = this.parseLiteral();
            it.conds.push([lo, hi]);
            if (this.isW() && !FIGS[this.peek().v] && this.peek().v !== 'ALL') break;
          }
        } else it.value = this.parseLiteral();
      } else if (w === 'SIGN') {
        this.acceptW('IS');
        it.signLead = this.expectW('LEADING', 'TRAILING') === 'LEADING';
        if (this.acceptW('SEPARATE')) { it.signSep = true; this.acceptW('CHARACTER'); }
      } else if (w === 'LEADING' || w === 'TRAILING') {
        it.signLead = w === 'LEADING';
        if (this.acceptW('SEPARATE')) { it.signSep = true; this.acceptW('CHARACTER'); }
      } else if (w === 'JUSTIFIED' || w === 'JUST') {
        this.acceptW('RIGHT'); it.justified = true;
      } else if (w === 'BLANK') {
        this.acceptW('WHEN'); this.expectW('ZERO', 'ZEROS', 'ZEROES'); it.bwz = true;
      } else if (w === 'SYNC' || w === 'SYNCHRONIZED') {
        this.acceptW('LEFT', 'RIGHT');
      } else if (w === 'GLOBAL' || w === 'EXTERNAL' || w === 'IS') {
        // ignored
      } else {
        this.fail(`"${w}" is not a valid clause in a data description entry.`);
      }
    }
    this.expectP('.');
    this.stats.data++;
    this.addItem(it, fd);
  }

  isClauseWord(w) {
    return ['PIC', 'PICTURE', 'REDEFINES', 'USAGE', 'OCCURS', 'VALUE', 'VALUES', 'SIGN', 'LEADING', 'TRAILING',
      'JUSTIFIED', 'JUST', 'BLANK', 'SYNC', 'SYNCHRONIZED', 'GLOBAL', 'EXTERNAL', 'IS', 'INDEXED', 'ASCENDING',
      'DESCENDING', 'TIMES', 'DEPENDING', 'KEY', 'TO', 'BY', 'ON', 'RENAMES'].includes(w) || !!USAGES[w];
  }

  parseLiteral() {
    const t = this.next();
    if (t.t === 'N') return { k: 'num', v: t.v };
    if (t.t === 'S' || t.t === 'X') return { k: 'str', s: t.v };
    if (t.t === 'W' && FIGS[t.v]) return { k: 'fig', f: FIGS[t.v] };
    if (t.t === 'W' && t.v === 'ALL') {
      const l = this.next();
      if (l.t === 'W' && FIGS[l.v]) return { k: 'fig', f: FIGS[l.v] };
      return { k: 'fig', f: 'ALL', s: l.v };
    }
    throw new ParseError(`"${t.v}" is not a valid literal.`, t.line);
  }

  addItem(it, fd) {
    const idx = this.items.length;
    if (it.level === 88) {
      const owner = this.stack[this.stack.length - 1];
      if (owner === undefined) { this.diag(it.line, 'S', 'Level 88 item has no conditional variable.'); return; }
      it.parent = owner;
      this.items.push(it);
      this.items[owner].condItems = this.items[owner].condItems || [];
      this.items[owner].condItems.push(idx);
      this.addName(it.name, idx);
      return;
    }
    if (it.level === 1 || it.level === 77) {
      this.stack = [];
      it.root = idx;
      if (fd) { fd.records.push(idx); it.fd = fd.name; }
    } else {
      while (this.stack.length && this.items[this.stack[this.stack.length - 1]].level >= it.level) this.stack.pop();
      if (!this.stack.length) { this.diag(it.line, 'S', `Level ${it.level} item "${it.name}" has no parent group; it was treated as level 01.`); it.level = 1; it.root = idx; }
      else {
        it.parent = this.stack[this.stack.length - 1];
        this.items[it.parent].children.push(idx);
        it.root = this.items[it.parent].root;
      }
    }
    if (it.redefinesName) {
      const sib = it.parent >= 0 ? this.items[it.parent].children.map((c) => this.items[c]).filter(Boolean) : this.items.filter((x) => x.level === it.level && x.parent === -1);
      const target = [...sib].reverse().find((x) => x.name === it.redefinesName && x !== it);
      if (!target) this.diag(it.line, 'S', `REDEFINES object "${it.redefinesName}" was not found.`);
      else it.redefines = this.items.indexOf(target);
    }
    this.items.push(it);
    this.stack.push(idx);
    if (it.name !== 'FILLER') this.addName(it.name, idx);
    if (it.indexNames) {
      for (const n of it.indexNames) {
        const ix = this.items.length;
        this.items.push({
          name: n, level: 77, section: 'WS', parent: -1, children: [], conds: [], root: ix, usage: 'INDEX',
          pic: 'S9(8)', value: { k: 'num', v: '1' }, isIndex: true, line: it.line,
        });
        this.addName(n, ix);
      }
    }
  }

  addName(name, idx) {
    if (!this.names.has(name)) this.names.set(name, []);
    this.names.get(name).push(idx);
  }

  addSpecial(name, pic, value) {
    if (this.names.has(name)) return;
    const ix = this.items.length;
    this.items.push({ name, level: 77, section: 'WS', parent: -1, children: [], conds: [], root: ix, usage: 'DISPLAY', pic, value, line: 0, special: true });
    this.addName(name, ix);
  }

  /** Compute storage layout for every record and allocate working storage. */
  finishData() {
    this.addSpecial('RETURN-CODE', 'S9(4)', { k: 'num', v: '0' });
    this.addSpecial('TALLY', '9(5)', { k: 'num', v: '0' });
    this.addSpecial('SORT-RETURN', 'S9(4)', { k: 'num', v: '0' });
    const items = this.items;
    for (const it of items) {
      if (it.level === 88) continue;
      if (!it.children.length) {
        let pic = it.pic;
        if (!pic) {
          if (it.usage === 'INDEX' || it.usage === 'POINTER') pic = 'S9(8)';
          else if (it.usage === 'COMP-1' || it.usage === 'COMP-2') pic = 'S9(9)V9(9)';
          else { this.diag(it.line, 'S', `"${it.name}" has no PICTURE clause.`); pic = 'X'; }
        }
        try { Object.assign(it, analyzePic(pic)); } catch { this.diag(it.line, 'S', `PICTURE string "${pic}" is not valid.`); Object.assign(it, analyzePic('X')); }
        if (it.cat === '9' && it.signSep) it.size += 1;
        if (it.pic && it.cat !== 'E') delete it.picOnly;
      } else {
        it.cat = 'G';
        if (it.pic) this.diag(it.line, 'E', `Group item "${it.name}" has a PICTURE clause; it was ignored.`);
      }
    }
    const layout = (ix, off) => {
      const it = items[ix];
      it.off = off;
      if (it.cat !== 'G') return it.size;
      let cur = off, max = off;
      for (const c of it.children) {
        const ch = items[c];
        const start = ch.redefines !== undefined ? items[ch.redefines].off : cur;
        const sz = layout(c, start) * (ch.occurs || 1);
        if (ch.redefines === undefined) cur = start + sz;
        max = Math.max(max, start + sz);
      }
      it.size = max - off;
      return it.size;
    };
    let ws = 0;
    const fdBase = {};
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.parent !== -1 || it.level === 88) continue;
      layout(i, 0);
      const total = it.size * (it.occurs || 1);
      if (it.section === 'LK') continue;
      if (it.fd) {
        if (fdBase[it.fd] === undefined) { fdBase[it.fd] = ws; this.fdSize = this.fdSize || {}; }
        it.rootOff = fdBase[it.fd];
        const f = this.files[it.fd];
        f.recSize = Math.max(f.recSize || 0, total);
        ws = Math.max(ws, it.rootOff + f.recSize);
      } else if (it.redefines !== undefined) {
        it.rootOff = items[it.redefines].rootOff;
      } else {
        it.rootOff = ws;
        ws += total;
      }
    }
    this.wsSize = ws;
    // dimensions: list of {n, stride} from outermost to innermost
    for (const it of items) {
      if (it.level === 88) continue;
      const dims = [];
      let cur = it;
      while (cur) {
        if (cur.occurs) dims.unshift({ n: cur.occurs, stride: cur.size });
        cur = cur.parent >= 0 ? items[cur.parent] : null;
      }
      it.dims = dims;
    }
    for (const f of Object.values(this.files)) {
      if (f.statusName) {
        const s = this.names.get(f.statusName);
        if (!s) this.diag(f.line, 'S', `FILE STATUS item "${f.statusName}" was not defined.`);
        else f.status = s[0];
      }
      if (!f.records.length) this.diag(f.line, 'E', `File "${f.name}" has no record description.`);
    }
    for (const it of items) {
      if (it.dependingName) {
        const d = this.names.get(it.dependingName);
        if (d) it.depending = d[0];
      }
    }
  }

  // ---------------------------------------------------------------- name resolution
  resolve(name, quals, line) {
    const cands = this.names.get(name);
    if (!cands) throw new ParseError(`"${name}" was not defined as a data-name.`, line);
    const ok = cands.filter((ix) => {
      let p = this.items[ix].parent;
      for (const q of quals) {
        while (p >= 0 && this.items[p].name !== q) p = this.items[p].parent;
        if (p < 0) return false;
        p = this.items[p].parent;
      }
      return true;
    });
    if (!ok.length) throw new ParseError(`"${name}" qualified by "${quals.join(' OF ')}" was not defined.`, line);
    if (ok.length > 1) throw new ParseError(`"${name}" was not a uniquely defined name. Qualify it.`, line);
    return ok[0];
  }

  // ---------------------------------------------------------------- operands & expressions
  parseRef() {
    const t = this.next();
    if (t.t !== 'W') throw new ParseError(`A data-name was expected, but "${t.v}" was found.`, t.line);
    const quals = [];
    while (this.isW('OF', 'IN') && this.peek(1).t === 'W') { this.next(); quals.push(this.next().v); }
    const item = this.resolve(t.v, quals, t.line);
    const ref = { k: 'ref', item };
    const it = this.items[item];
    if (this.isP('(')) {
      const colon = this.parenHasColon();
      if (!colon && (it.dims?.length || (it.level === 88 && this.items[it.parent].dims?.length))) {
        this.next();
        ref.subs = [];
        while (!this.isP(')') && !this.atEnd()) ref.subs.push(this.parseExpr());
        this.expectP(')');
      }
      if (this.isP('(') && this.parenHasColon()) ref.rm = this.parseRefMod();
    }
    return ref;
  }

  parenHasColon() {
    let depth = 0;
    for (let i = this.p; i < this.t.length; i++) {
      const t = this.t[i];
      if (t.t === 'P' && t.v === '(') depth++;
      else if (t.t === 'P' && t.v === ')') { depth--; if (depth === 0) return false; }
      else if (t.t === 'P' && t.v === ':' && depth === 1) return true;
      else if (t.t === 'P' && t.v === '.') return false;
    }
    return false;
  }

  parseRefMod() {
    this.expectP('(');
    const s = this.parseExpr();
    this.expectP(':');
    const l = this.isP(')') ? null : this.parseExpr();
    this.expectP(')');
    return { s, l };
  }

  isOperandStart() {
    const t = this.peek();
    if (t.t === 'N' || t.t === 'S' || t.t === 'X') return true;
    if (t.t !== 'W') return false;
    return this.isDataName(t.v) || !!FIGS[t.v] || t.v === 'ALL' || t.v === 'FUNCTION' || (t.v === 'LENGTH' && this.isWAt(1, 'OF'));
  }

  parseOperand() {
    const t = this.peek();
    if (t.t === 'N') { this.next(); return { k: 'num', v: t.v }; }
    if (t.t === 'S' || t.t === 'X') { this.next(); return { k: 'str', s: t.v }; }
    if (t.t === 'W') {
      if (FIGS[t.v]) { this.next(); return { k: 'fig', f: FIGS[t.v] }; }
      if (t.v === 'ALL') return this.parseLiteral();
      if (t.v === 'FUNCTION') return this.parseFunction();
      if (t.v === 'LENGTH' && this.isWAt(1, 'OF')) { this.next(); this.next(); return { k: 'len', ref: this.parseRef() }; }
      return this.parseRef();
    }
    throw new ParseError(`An operand was expected, but "${t.v || 'end of source'}" was found.`, t.line);
  }

  parseFunction() {
    this.next();
    const name = this.next().v;
    const node = { k: 'fn', name, args: [] };
    const zeroArg = ['CURRENT-DATE', 'WHEN-COMPILED', 'PI', 'E'].includes(name);
    if (this.isP('(') && !(zeroArg && this.parenHasColon())) {
      this.next();
      while (!this.isP(')') && !this.atEnd()) {
        if (name === 'TRIM' && this.isW('LEADING', 'TRAILING')) { node.mode = this.next().v; continue; }
        node.args.push(this.parseExpr());
      }
      this.expectP(')');
    }
    if (this.isP('(') && this.parenHasColon()) node.rm = this.parseRefMod();
    return node;
  }

  parseExpr() {
    let a = this.parseMul();
    for (;;) {
      const t = this.peek();
      if (t.t === 'N' && /^[+-]/.test(t.v)) {
        // "A -1" : split the signed literal into an operator and a number
        this.t.splice(this.p, 1, { t: 'P', v: t.v[0], line: t.line }, { t: 'N', v: t.v.slice(1), line: t.line });
        continue;
      }
      if (this.isP('+') || this.isP('-')) {
        const op = this.next().v;
        a = { k: 'bin', op, a, b: this.parseMul() };
      } else return a;
    }
  }

  parseMul() {
    let a = this.parsePow();
    while (this.isP('*') || this.isP('/')) {
      const op = this.next().v;
      a = { k: 'bin', op, a, b: this.parsePow() };
    }
    return a;
  }

  parsePow() {
    const a = this.parseUnary();
    if (this.acceptP('**')) return { k: 'bin', op: '**', a, b: this.parsePow() };
    return a;
  }

  parseUnary() {
    if (this.acceptP('-')) return { k: 'neg', a: this.parseUnary() };
    if (this.acceptP('+')) return this.parseUnary();
    if (this.acceptP('(')) {
      const e = this.parseExpr();
      this.expectP(')');
      return e;
    }
    return this.parseOperand();
  }

  // ---------------------------------------------------------------- conditions
  parseCond() {
    let a = this.parseAnd();
    while (this.acceptW('OR')) a = { k: 'or', a, b: this.parseAnd() };
    return a;
  }

  parseAnd() {
    let a = this.parseNotCond();
    while (this.acceptW('AND')) a = { k: 'and', a, b: this.parseNotCond() };
    return a;
  }

  parseNotCond() {
    if (this.isW('NOT') && !this.relopAt(1)) {
      this.next();
      return { k: 'not', a: this.parseNotCond() };
    }
    return this.parseSimpleCond();
  }

  relopAt(k) {
    let t = this.peek(k);
    if (t.t === 'W' && t.v === 'IS') t = this.peek(++k);
    if (t.t === 'W' && t.v === 'NOT') t = this.peek(++k);
    if (t.t === 'P' && ['=', '>', '<', '>=', '<=', '<>'].includes(t.v)) return true;
    return t.t === 'W' && ['EQUAL', 'GREATER', 'LESS', 'EQUALS'].includes(t.v);
  }

  parseRelop() {
    this.acceptW('IS');
    const not = !!this.acceptW('NOT');
    let op = null;
    const t = this.peek();
    if (t.t === 'P' && ['=', '>', '<', '>=', '<=', '<>'].includes(t.v)) { this.next(); op = t.v; }
    else if (this.acceptW('EQUAL', 'EQUALS')) { this.acceptW('TO'); op = '='; }
    else if (this.acceptW('GREATER')) {
      this.acceptW('THAN');
      if (this.isW('OR') && this.isWAt(1, 'EQUAL')) { this.next(); this.next(); this.acceptW('TO'); op = '>='; } else op = '>';
    } else if (this.acceptW('LESS')) {
      this.acceptW('THAN');
      if (this.isW('OR') && this.isWAt(1, 'EQUAL')) { this.next(); this.next(); this.acceptW('TO'); op = '<='; } else op = '<';
    }
    if (!op) this.fail('A relational operator was expected.');
    return not ? NEGATE[op] : op;
  }

  parseSimpleCond() {
    if (this.relopAt(0)) {
      if (!this.lastRel) this.fail('Abbreviated condition has no subject.');
      const op = this.parseRelop();
      const b = this.parseExpr();
      this.lastRel = { a: this.lastRel.a, op };
      return { k: 'rel', op, a: this.lastRel.a, b };
    }
    if (this.isP('(')) {
      const save = this.p;
      const saveRel = this.lastRel;
      try {
        this.next();
        const c = this.parseCond();
        this.expectP(')');
        if (!this.relopAt(0) && !this.isP('+') && !this.isP('-') && !this.isP('*') && !this.isP('/')) return c;
      } catch { /* not a parenthesized condition */ }
      this.p = save;
      this.lastRel = saveRel;
    }
    const a = this.parseExpr();
    if (a.k === 'ref' && this.items[a.item].level === 88) return { k: 'cn', ref: a };
    const k = this.p;
    if (this.isW('IS')) this.next();
    let not = false;
    if (this.isW('NOT') && !this.relopAt(0)) { this.next(); not = true; }
    const w = this.peek();
    if (w.t === 'W' && ['NUMERIC', 'ALPHABETIC', 'ALPHABETIC-UPPER', 'ALPHABETIC-LOWER'].includes(w.v)) {
      this.next();
      return { k: 'cls', a, cls: w.v, not };
    }
    if (w.t === 'W' && ['POSITIVE', 'NEGATIVE'].includes(w.v) || (w.t === 'W' && w.v === 'ZERO' && (not || this.p !== k))) {
      this.next();
      return { k: 'sgn', a, s: w.v, not };
    }
    this.p = k;
    if (!this.relopAt(0)) {
      if (this.lastRel) return { k: 'rel', op: this.lastRel.op, a: this.lastRel.a, b: a };
      this.fail('A relational operator was expected in the condition.');
    }
    const op = this.parseRelop();
    const b = this.parseExpr();
    this.lastRel = { a, op };
    return { k: 'rel', op, a, b };
  }

  // ---------------------------------------------------------------- procedure division
  parseProcedure() {
    const line = this.next().line;
    this.next();
    this.using = [];
    if (this.acceptW('USING')) {
      while (this.isW() && !this.isW('RETURNING')) {
        if (this.acceptW('BY')) { this.next(); continue; }
        const r = this.parseRef();
        if (this.items[r.item].section !== 'LK') this.diag(line, 'S', `USING item "${this.items[r.item].name}" is not in the LINKAGE SECTION.`);
        this.using.push(r.item);
      }
    }
    if (this.acceptW('RETURNING')) this.parseRef();
    this.expectP('.');
    if (this.isW('DECLARATIVES')) {
      this.diag(this.peek().line, 'W', 'DECLARATIVES are not supported and were skipped.');
      while (!this.atEnd() && !(this.isW('END') && this.isWAt(1, 'DECLARATIVES'))) this.next();
      this.next(); this.next(); this.acceptP('.');
    }
    for (const c of this.pendingCursors || []) {
      try { this.declareCursor(c.name, c.text, c.line); } catch (e) { this.recover(e, false); }
    }
    this.paras = [];
    let section = null;
    let cur = null;
    while (!this.atEnd()) {
      const t = this.peek();
      if (t.t === 'W' && t.v === 'END' && this.isWAt(1, 'PROGRAM')) { this.skipToPeriod(); break; }
      if (t.t === 'W' && this.isWAt(1, 'SECTION') && !VERBS.has(t.v)) {
        this.next(); this.next(); this.acceptP('.');
        section = t.v;
        cur = { name: t.v, section: t.v, isSection: true, sentences: [], line: t.line };
        this.paras.push(cur);
        continue;
      }
      if (t.t === 'W' && !VERBS.has(t.v) && this.peek(1).t === 'P' && this.peek(1).v === '.') {
        this.next(); this.next();
        cur = { name: t.v, section, sentences: [], line: t.line };
        this.paras.push(cur);
        continue;
      }
      if (!cur) { cur = { name: '', section, sentences: [], line: t.line }; this.paras.push(cur); }
      const stmts = this.parseStatements();
      if (!this.acceptP('.')) {
        const bad = this.peek();
        if (bad.t === 'EOF') { cur.sentences.push(stmts); break; }
        this.diag(bad.line, 'S', `"${bad.v}" was found where a verb was expected. Text was skipped to the next period.`);
        this.skipToPeriod();
      }
      if (stmts.length) cur.sentences.push(stmts);
    }
  }

  recover(e, skip = true) {
    if (!(e instanceof ParseError)) throw e;
    this.diag(e.line, e.sev, e.message);
    if (skip) this.skipToPeriod();
  }

  parseStatements() {
    const out = [];
    for (;;) {
      const t = this.peek();
      if (t.t === 'SQL') {
        this.next();
        try { out.push(this.parseSql(t)); } catch (e) { this.recover(e, false); }
        continue;
      }
      if (t.t !== 'W' || !VERBS.has(t.v)) break;
      const start = this.p;
      try {
        this.lastRel = null;
        const s = this.parseStatement();
        if (s) { s.line = s.line || t.line; out.push(s); this.stats.proc++; }
      } catch (e) {
        if (!(e instanceof ParseError)) throw e;
        this.diag(e.line, e.sev, e.message);
        if (this.p === start) this.next();
        while (!this.atEnd() && !this.isP('.')) this.next();
        break;
      }
    }
    return out;
  }

  procRef(name, line) { this.procRefs.push({ name, line }); return name; }

  parseTargets(allowRounded = true) {
    const out = [];
    while (this.isW() && this.isDataName(this.peek().v)) {
      const ref = this.parseRef();
      const round = allowRounded && !!this.acceptW('ROUNDED');
      out.push({ ref, round });
    }
    if (!out.length) this.fail(`A receiving data item was expected, but "${this.peek().v}" was found.`);
    return out;
  }

  parseSizeError(n, end) {
    if ((this.isW('ON') && this.isWAt(1, 'SIZE')) || this.isW('SIZE')) {
      this.acceptW('ON'); this.expectW('SIZE'); this.expectW('ERROR');
      n.onSize = this.parseStatements();
    }
    if (this.isW('NOT') && (this.isWAt(1, 'ON') || this.isWAt(1, 'SIZE'))) {
      this.next(); this.acceptW('ON'); this.expectW('SIZE'); this.expectW('ERROR');
      n.notOnSize = this.parseStatements();
    }
    this.acceptW(end);
  }

  parsePhrase(n, words, key, notKey) {
    // e.g. [AT] END / NOT [AT] END,  [ON] OVERFLOW / NOT [ON] OVERFLOW
    const [opt, main] = words;
    if ((this.isW(opt) && this.isWAt(1, main)) || this.isW(main)) {
      this.acceptW(opt); this.next();
      n[key] = this.parseStatements();
    }
    if (this.isW('NOT') && (this.isWAt(1, opt) || this.isWAt(1, main))) {
      this.next(); this.acceptW(opt); this.expectW(main);
      n[notKey] = this.parseStatements();
    }
  }

  parseStatement() {
    const verb = this.next();
    const line = verb.line;
    switch (verb.v) {
      case 'MOVE': {
        const corr = !!this.acceptW('CORRESPONDING', 'CORR');
        const src = this.parseOperand();
        this.expectW('TO');
        const dst = this.parseTargets(false).map((x) => x.ref);
        return { op: 'MOVE', src, dst, corr, line };
      }
      case 'DISPLAY': {
        const items = [];
        while (this.isOperandStart()) items.push(this.parseOperand());
        const n = { op: 'DISPLAY', items, line };
        if (this.acceptW('UPON')) n.upon = this.next().v;
        if (this.acceptW('WITH')) { this.expectW('NO'); this.expectW('ADVANCING'); n.noAdv = true; }
        else if (this.acceptW('NO')) { this.expectW('ADVANCING'); n.noAdv = true; }
        this.acceptW('END-DISPLAY');
        return n;
      }
      case 'ACCEPT': {
        const dst = this.parseRef();
        const n = { op: 'ACCEPT', dst, from: 'SYSIN', line };
        if (this.acceptW('FROM')) {
          n.from = this.next().v;
          if (n.from === 'DATE' && this.acceptW('YYYYMMDD')) n.from = 'DATE8';
          if (n.from === 'DAY' && this.acceptW('YYYYDDD')) n.from = 'DAY7';
        }
        this.acceptW('END-ACCEPT');
        return n;
      }
      case 'ADD': case 'SUBTRACT': {
        const corr = this.acceptW('CORRESPONDING', 'CORR');
        if (corr) this.fail(`${verb.v} CORRESPONDING is not supported.`);
        const prep = verb.v === 'ADD' ? 'TO' : 'FROM';
        const srcs = [];
        while (!this.isW(prep, 'GIVING') && !this.atEnd()) srcs.push(this.parseOperand());
        const n = { op: verb.v, srcs, line };
        if (this.acceptW(prep)) {
          const tos = this.parseTargets();
          if (this.acceptW('GIVING')) {
            if (verb.v === 'ADD') srcs.push(...tos.map((t) => t.ref));
            else n.minuend = tos[0].ref;
            n.giving = this.parseTargets();
          } else n.tos = tos;
        } else {
          this.expectW('GIVING');
          n.giving = this.parseTargets();
        }
        this.parseSizeError(n, 'END-' + verb.v);
        return n;
      }
      case 'MULTIPLY': {
        const a = this.parseOperand();
        this.expectW('BY');
        const n = { op: 'MULTIPLY', a, line };
        if (this.isOperandStart() && !(this.isW() && this.isDataName(this.peek().v))) n.b = this.parseOperand();
        else {
          const tos = this.parseTargets();
          if (this.isW('GIVING')) n.b = tos[0].ref; else n.tos = tos;
        }
        if (this.acceptW('GIVING')) n.giving = this.parseTargets();
        this.parseSizeError(n, 'END-MULTIPLY');
        return n;
      }
      case 'DIVIDE': {
        const a = this.parseOperand();
        const n = { op: 'DIVIDE', line };
        const prep = this.expectW('INTO', 'BY');
        if (this.isOperandStart() && !(this.isW() && this.isDataName(this.peek().v))) {
          n.divisorFirst = prep === 'INTO';
          n.a = a; n.b = this.parseOperand();
        } else {
          const tos = this.parseTargets();
          n.a = a; n.b = tos[0].ref; n.divisorFirst = prep === 'INTO';
          if (!this.isW('GIVING')) { n.tos = tos; }
        }
        if (this.acceptW('GIVING')) {
          n.giving = this.parseTargets();
          if (this.acceptW('REMAINDER')) n.remainder = this.parseRef();
        }
        this.parseSizeError(n, 'END-DIVIDE');
        return n;
      }
      case 'COMPUTE': {
        const tgts = this.parseTargets();
        if (!this.acceptP('=')) this.expectW('EQUAL');
        const expr = this.parseExpr();
        const n = { op: 'COMPUTE', tgts, expr, line };
        this.parseSizeError(n, 'END-COMPUTE');
        return n;
      }
      case 'IF': {
        const cond = this.parseCond();
        this.acceptW('THEN');
        const n = { op: 'IF', cond, line };
        n.then = this.parseBranch();
        if (this.acceptW('ELSE')) n.else = this.parseBranch();
        this.acceptW('END-IF');
        return n;
      }
      case 'EVALUATE': return this.parseEvaluate(line);
      case 'PERFORM': return this.parsePerform(line);
      case 'GO': {
        this.acceptW('TO');
        const targets = [];
        while (this.isW() && !VERBS.has(this.peek().v) && !this.isW('DEPENDING')) targets.push(this.procRef(this.next().v, line));
        const n = { op: 'GOTO', targets, line };
        if (this.acceptW('DEPENDING')) { this.acceptW('ON'); n.depending = this.parseRef(); }
        if (!targets.length) this.fail('GO TO without a procedure name is not supported.');
        return n;
      }
      case 'STOP':
        if (this.acceptW('RUN')) return { op: 'STOP', line };
        return { op: 'DISPLAY', items: [this.parseOperand()], upon: 'CONSOLE', line };
      case 'GOBACK': return { op: 'GOBACK', line };
      case 'CONTINUE': return { op: 'CONTINUE', line };
      case 'NEXT': this.expectW('SENTENCE'); return { op: 'NEXTSENT', line };
      case 'EXIT': {
        if (this.acceptW('PROGRAM')) return { op: 'GOBACK', line };
        if (this.acceptW('PERFORM')) return { op: 'EXITPERFORM', cycle: !!this.acceptW('CYCLE'), line };
        if (this.acceptW('PARAGRAPH')) return { op: 'EXITPARA', line };
        if (this.acceptW('SECTION')) return { op: 'EXITSECTION', line };
        return { op: 'CONTINUE', line };
      }
      case 'OPEN': {
        const modes = [];
        while (this.isW('INPUT', 'OUTPUT', 'EXTEND', 'I-O')) {
          const mode = this.next().v;
          const files = [];
          while (this.isW() && this.files[this.peek().v]) files.push(this.next().v);
          if (!files.length) this.fail(`A file name was expected after OPEN ${mode}.`);
          modes.push({ mode, files });
        }
        if (!modes.length) this.fail('OPEN requires INPUT, OUTPUT, EXTEND or I-O.');
        return { op: 'OPEN', modes, line };
      }
      case 'CLOSE': {
        const files = [];
        while (this.isW() && this.files[this.peek().v]) {
          files.push(this.next().v);
          if (this.acceptW('WITH')) this.acceptW('LOCK', 'NO');
          this.acceptW('REWIND', 'LOCK');
        }
        if (!files.length) this.fail(`"${this.peek().v}" is not a file name.`);
        return { op: 'CLOSE', files, line };
      }
      case 'READ': {
        const file = this.next().v;
        if (!this.files[file]) this.fail(`"${file}" is not a file name.`);
        this.acceptW('NEXT'); this.acceptW('RECORD');
        const n = { op: 'READ', file, line };
        if (this.acceptW('INTO')) n.into = this.parseRef();
        if (this.acceptW('KEY')) { this.acceptW('IS'); this.parseRef(); }
        this.parsePhrase(n, ['AT', 'END'], 'atEnd', 'notAtEnd');
        this.parsePhrase(n, ['INVALID', 'KEY'], 'atEnd', 'notAtEnd');
        this.acceptW('END-READ');
        return n;
      }
      case 'WRITE': case 'REWRITE': {
        const rec = this.parseRef();
        const file = Object.values(this.files).find((f) => f.records.includes(rec.item));
        if (!file) this.fail(`"${this.items[rec.item].name}" is not a record of a file.`);
        const n = { op: verb.v, rec: rec.item, file: file.name, line };
        if (this.acceptW('FROM')) n.from = this.parseOperand();
        if (this.isW('BEFORE', 'AFTER')) {
          n.adv = this.next().v;
          this.acceptW('ADVANCING');
          if (this.acceptW('PAGE')) n.lines = 'PAGE';
          else if (this.isOperandStart()) { n.lines = this.parseOperand(); this.acceptW('LINE', 'LINES'); }
          else this.next();
        }
        this.parsePhrase(n, ['AT', 'END-OF-PAGE'], 'eop', 'notEop');
        this.parsePhrase(n, ['AT', 'EOP'], 'eop', 'notEop');
        this.parsePhrase(n, ['INVALID', 'KEY'], 'eop', 'notEop');
        this.acceptW('END-WRITE', 'END-REWRITE');
        return n;
      }
      case 'INITIALIZE': {
        const refs = this.parseTargets(false).map((x) => x.ref);
        const n = { op: 'INITIALIZE', refs, line };
        if (this.acceptW('REPLACING')) {
          n.replacing = {};
          while (this.isW('ALPHANUMERIC', 'NUMERIC', 'ALPHABETIC', 'NUMERIC-EDITED', 'ALPHANUMERIC-EDITED')) {
            const cat = this.next().v;
            this.acceptW('DATA'); this.expectW('BY');
            n.replacing[cat] = this.parseOperand();
          }
        }
        this.acceptW('END-INITIALIZE');
        return n;
      }
      case 'STRING': {
        const parts = [];
        while (!this.isW('INTO') && !this.atEnd()) {
          const srcs = [];
          while (!this.isW('DELIMITED', 'INTO') && !this.atEnd()) srcs.push(this.parseOperand());
          let delim = 'SIZE';
          if (this.acceptW('DELIMITED')) {
            this.acceptW('BY');
            delim = this.acceptW('SIZE') ? 'SIZE' : this.parseOperand();
          }
          for (const s of srcs) parts.push({ src: s, delim });
        }
        this.expectW('INTO');
        const n = { op: 'STRING', parts, into: this.parseRef(), line };
        if (this.acceptW('WITH') || this.isW('POINTER')) { this.expectW('POINTER'); n.pointer = this.parseRef(); }
        this.parsePhrase(n, ['ON', 'OVERFLOW'], 'overflow', 'notOverflow');
        this.acceptW('END-STRING');
        return n;
      }
      case 'UNSTRING': {
        const src = this.parseRef();
        const n = { op: 'UNSTRING', src, delims: [], intos: [], line };
        if (this.acceptW('DELIMITED')) {
          this.acceptW('BY');
          do {
            const all = !!this.acceptW('ALL');
            n.delims.push({ all, op: this.parseOperand() });
          } while (this.acceptW('OR'));
        }
        this.expectW('INTO');
        while (this.isW() && this.isDataName(this.peek().v)) {
          const into = { ref: this.parseRef() };
          if (this.acceptW('DELIMITER')) { this.acceptW('IN'); into.delimIn = this.parseRef(); }
          if (this.acceptW('COUNT')) { this.acceptW('IN'); into.countIn = this.parseRef(); }
          n.intos.push(into);
        }
        if (this.acceptW('WITH') || this.isW('POINTER')) { this.expectW('POINTER'); n.pointer = this.parseRef(); }
        if (this.acceptW('TALLYING')) { this.acceptW('IN'); n.tallying = this.parseRef(); }
        this.parsePhrase(n, ['ON', 'OVERFLOW'], 'overflow', 'notOverflow');
        this.acceptW('END-UNSTRING');
        return n;
      }
      case 'INSPECT': return this.parseInspect(line);
      case 'SET': {
        const refs = [];
        while (this.isW() && this.isDataName(this.peek().v)) refs.push(this.parseRef());
        if (!refs.length) this.fail('SET requires a receiving item.');
        if (this.acceptW('TO')) {
          if (this.acceptW('TRUE')) return { op: 'SET', kind: 'TRUE', refs, line };
          if (this.acceptW('FALSE')) return { op: 'SET', kind: 'FALSE', refs, line };
          return { op: 'SET', kind: 'TO', refs, val: this.parseExpr(), line };
        }
        const dir = this.expectW('UP', 'DOWN');
        this.expectW('BY');
        return { op: 'SET', kind: dir, refs, val: this.parseExpr(), line };
      }
      case 'SEARCH': {
        const all = !!this.acceptW('ALL');
        const tbl = this.parseRef();
        const it = this.items[tbl.item];
        if (!it.occurs) this.fail(`"${it.name}" is not a table (no OCCURS clause).`);
        const n = { op: 'SEARCH', all, table: tbl.item, whens: [], line };
        const ixName = it.indexNames?.[0];
        if (!ixName) this.fail(`Table "${it.name}" has no INDEXED BY phrase.`);
        n.index = this.names.get(ixName)[0];
        if (this.acceptW('VARYING')) n.varying = this.parseRef();
        this.parsePhrase(n, ['AT', 'END'], 'atEnd', 'notAtEnd');
        while (this.acceptW('WHEN')) {
          const cond = this.parseCond();
          n.whens.push({ cond, body: this.parseBranch() });
        }
        this.acceptW('END-SEARCH');
        return n;
      }
      case 'CALL': {
        const prog = this.parseOperand();
        const n = { op: 'CALL', prog, using: [], line };
        if (this.acceptW('USING')) {
          let mode = 'REF';
          for (;;) {
            if (this.acceptW('BY')) { const m = this.next().v; mode = m === 'CONTENT' ? 'CONTENT' : m === 'VALUE' ? 'CONTENT' : 'REF'; continue; }
            if (this.acceptW('OMITTED')) { n.using.push({ mode: 'OMIT' }); continue; }
            if (!this.isOperandStart()) break;
            n.using.push({ mode, op: this.parseOperand() });
          }
        }
        if (this.acceptW('RETURNING')) n.returning = this.parseRef();
        this.parsePhrase(n, ['ON', 'EXCEPTION'], 'onExc', 'notOnExc');
        this.parsePhrase(n, ['ON', 'OVERFLOW'], 'onExc', 'notOnExc');
        this.acceptW('END-CALL');
        return n;
      }
      case 'CANCEL': {
        const progs = [];
        while (this.isOperandStart()) progs.push(this.parseOperand());
        return { op: 'CANCEL', progs, line };
      }
      default:
        this.fail(`The "${verb.v}" statement is not supported by this compiler.`);
    }
    return null;
  }

  parseBranch() {
    if (this.isW('NEXT') && this.isWAt(1, 'SENTENCE')) { this.next(); this.next(); return [{ op: 'NEXTSENT' }]; }
    return this.parseStatements();
  }

  parseEvaluate(line) {
    const subjects = [];
    do {
      if (this.acceptW('TRUE')) subjects.push({ kind: 'TRUE' });
      else if (this.acceptW('FALSE')) subjects.push({ kind: 'FALSE' });
      else subjects.push({ kind: 'expr', e: this.parseExpr() });
    } while (this.acceptW('ALSO'));
    const n = { op: 'EVALUATE', subjects, whens: [], line };
    while (this.isW('WHEN')) {
      const conds = [];
      let other = false;
      while (this.acceptW('WHEN')) {
        if (this.acceptW('OTHER')) { other = true; break; }
        const objs = [];
        let i = 0;
        do { objs.push(this.parseWhenObj(subjects[i++] || subjects[0])); } while (this.acceptW('ALSO'));
        conds.push(objs);
      }
      const body = this.parseStatements();
      if (other) { n.other = body; break; }
      n.whens.push({ conds, body });
    }
    this.acceptW('END-EVALUATE');
    return n;
  }

  parseWhenObj(subj) {
    if (this.acceptW('ANY')) return { any: true };
    if (subj.kind !== 'expr') {
      if (this.acceptW('TRUE')) return { bool: true };
      if (this.acceptW('FALSE')) return { bool: false };
      this.lastRel = null;
      return { cond: this.parseCond() };
    }
    const not = !!this.acceptW('NOT');
    const v = this.parseExpr();
    const o = { val: v, not };
    if (this.acceptW('THRU', 'THROUGH')) o.thru = this.parseExpr();
    return o;
  }

  parsePerform(line) {
    const n = { op: 'PERFORM', line };
    const t = this.peek();
    if (t.t === 'W' && !VERBS.has(t.v) && !['UNTIL', 'VARYING', 'WITH', 'TEST'].includes(t.v) && !this.isWAt(1, 'TIMES') && !this.isDataName(t.v)) {
      n.proc = this.procRef(this.next().v, t.line);
      if (this.acceptW('OF', 'IN')) this.next();
      if (this.acceptW('THRU', 'THROUGH')) n.thru = this.procRef(this.next().v, t.line);
    }
    if (this.acceptW('WITH')) { this.expectW('TEST'); n.test = this.expectW('BEFORE', 'AFTER'); }
    else if (this.acceptW('TEST')) n.test = this.expectW('BEFORE', 'AFTER');
    if (this.acceptW('UNTIL')) n.until = this.parseCond();
    else if (this.acceptW('VARYING')) {
      n.varying = [this.parseVary()];
      while (this.acceptW('AFTER')) n.varying.push(this.parseVary());
    } else if (this.isOperandStart() && !(n.proc === undefined && this.isW() && VERBS.has(this.peek().v))) {
      const save = this.p;
      const times = this.parseOperand();
      if (this.acceptW('TIMES')) n.times = times; else this.p = save;
    }
    if (n.proc === undefined) {
      n.body = this.parseStatements();
      this.expectW('END-PERFORM');
    }
    return n;
  }

  parseVary() {
    const ref = this.parseRef();
    this.expectW('FROM');
    const from = this.parseExpr();
    this.expectW('BY');
    const by = this.parseExpr();
    this.expectW('UNTIL');
    this.lastRel = null;
    const until = this.parseCond();
    return { ref, from, by, until };
  }

  parseBeforeAfter(o) {
    while (this.isW('BEFORE', 'AFTER')) {
      const w = this.next().v.toLowerCase();
      this.acceptW('INITIAL');
      o[w] = this.parseOperand();
    }
  }

  parseInspect(line) {
    const ref = this.parseRef();
    const n = { op: 'INSPECT', ref, line };
    if (this.acceptW('TALLYING')) {
      n.tallying = [];
      while (this.isW() && this.isDataName(this.peek().v) && this.isWAt(this.refLength(), 'FOR')) {
        const cnt = this.parseRef();
        this.expectW('FOR');
        const fors = [];
        for (;;) {
          if (this.acceptW('CHARACTERS')) { const f = { kind: 'CHARACTERS' }; this.parseBeforeAfter(f); fors.push(f); continue; }
          if (this.isW('ALL', 'LEADING')) {
            const kind = this.next().v;
            do {
              const f = { kind, lit: this.parseOperand() };
              this.parseBeforeAfter(f);
              fors.push(f);
            } while ((this.peek().t === 'S' || this.peek().t === 'X' || (this.isW() && FIGS[this.peek().v])));
            continue;
          }
          break;
        }
        n.tallying.push({ cnt, fors });
      }
    }
    if (this.acceptW('REPLACING')) {
      n.replacing = [];
      for (;;) {
        if (this.acceptW('CHARACTERS')) {
          this.expectW('BY');
          const r = { kind: 'CHARACTERS', to: this.parseOperand() };
          this.parseBeforeAfter(r);
          n.replacing.push(r);
          continue;
        }
        if (this.isW('ALL', 'LEADING', 'FIRST')) {
          const kind = this.next().v;
          do {
            const from = this.parseOperand();
            this.expectW('BY');
            const r = { kind, from, to: this.parseOperand() };
            this.parseBeforeAfter(r);
            n.replacing.push(r);
          } while (this.peek().t === 'S' || this.peek().t === 'X' || (this.isW() && FIGS[this.peek().v]));
          continue;
        }
        break;
      }
    }
    if (this.acceptW('CONVERTING')) {
      const from = this.parseOperand();
      this.expectW('TO');
      n.converting = { from, to: this.parseOperand() };
      this.parseBeforeAfter(n.converting);
    }
    if (!n.tallying && !n.replacing && !n.converting) this.fail('INSPECT requires TALLYING, REPLACING or CONVERTING.');
    return n;
  }

  /** Token count of a reference starting at the current position (name + qualifiers + parens). */
  refLength() {
    let k = 1;
    while (this.isWAt(k, 'OF', 'IN')) k += 2;
    while (this.peek(k).t === 'P' && this.peek(k).v === '(') {
      let depth = 0;
      do {
        const t = this.peek(k);
        if (t.t === 'P' && t.v === '(') depth++;
        if (t.t === 'P' && t.v === ')') depth--;
        k++;
      } while (depth > 0 && this.peek(k).t !== 'EOF');
    }
    return k;
  }

  // ---------------------------------------------------------------- embedded SQL
  hostVars(text, line) {
    const vars = [];
    const sql = text.replace(/:([A-Z0-9][A-Z0-9-]*)(?:\.([A-Z0-9][A-Z0-9-]*))?(?:\s*(?::|INDICATOR\s+:)\s*([A-Z0-9][A-Z0-9-]*))?/gi, (_, a, b, ind) => {
      const name = (b || a).toUpperCase();
      const quals = b ? [a.toUpperCase()] : [];
      const item = this.resolve(name, quals, line);
      const v = { ref: { k: 'ref', item } };
      if (ind) v.ind = { k: 'ref', item: this.resolve(ind.toUpperCase(), [], line) };
      vars.push(v);
      return '?';
    });
    return { sql, vars };
  }

  /** Expand a host structure into its elementary items (VARCHAR 49-level pairs stay whole). */
  expandHost(v) {
    const it = this.items[v.ref.item];
    if (it.cat !== 'G' || this.isVarchar(it)) return [v];
    const out = [];
    const walk = (ix) => {
      const x = this.items[ix];
      if (x.cat !== 'G' || this.isVarchar(x)) out.push({ ref: { k: 'ref', item: ix } });
      else x.children.forEach(walk);
    };
    it.children.forEach(walk);
    return out;
  }

  isVarchar(it) {
    return it.cat === 'G' && it.children.length === 2 && it.children.every((c) => this.items[c].level === 49);
  }

  declareCursor(name, text, line) {
    const { sql, vars } = this.hostVars(text, line);
    this.cursors[name] = { sql, ins: vars, line };
  }

  parseSql(tok) {
    const line = tok.line;
    const text = tok.v.replace(/\s+/g, ' ').trim();
    const up = text.toUpperCase();
    const node = { op: 'SQL', line, whenever: { ...this.whenever } };
    let m;
    if ((m = /^WHENEVER\s+(SQLERROR|SQLWARNING|NOT\s+FOUND)\s+(CONTINUE|GO\s*TO\s+:?([A-Z0-9-]+))$/i.exec(text))) {
      const key = /^SQLERROR/i.test(m[1]) ? 'err' : /^NOT/i.test(m[1]) ? 'nf' : 'warn';
      this.whenever[key] = m[3] ? this.procRef(m[3].toUpperCase(), line) : null;
      return { op: 'CONTINUE', line };
    }
    if ((m = /^DECLARE\s+([A-Z0-9_-]+)\s+.*?CURSOR\s+(?:WITH\s+(?:HOLD|RETURN)\s+)*FOR\s+(.*)$/is.exec(text))) {
      this.declareCursor(m[1].toUpperCase(), m[2], line);
      return { op: 'CONTINUE', line };
    }
    if (/^(BEGIN|END)\s+DECLARE\s+SECTION/i.test(up) || /^DECLARE\s+\S+\s+TABLE/i.test(up) || /^INCLUDE\b/i.test(up)) return { op: 'CONTINUE', line };
    if ((m = /^OPEN\s+([A-Z0-9_-]+)$/i.exec(text))) return { ...node, kind: 'OPEN', cursor: m[1].toUpperCase() };
    if ((m = /^CLOSE\s+([A-Z0-9_-]+)$/i.exec(text))) return { ...node, kind: 'CLOSE', cursor: m[1].toUpperCase() };
    if ((m = /^FETCH\s+(?:NEXT\s+)?(?:FROM\s+)?([A-Z0-9_-]+)\s+INTO\s+(.*)$/i.exec(text))) {
      const outs = this.hostVars(m[2], line).vars.flatMap((v) => this.expandHost(v));
      return { ...node, kind: 'FETCH', cursor: m[1].toUpperCase(), outs };
    }
    if ((m = /^SELECT\s+(.*?)\s+INTO\s+(.*?)\s+FROM\s+(.*)$/is.exec(text))) {
      const outs = this.hostVars(m[2], line).vars.flatMap((v) => this.expandHost(v));
      const { sql, vars } = this.hostVars(`SELECT ${m[1]} FROM ${m[3]}`, line);
      return { ...node, kind: 'SELECTINTO', sql, ins: vars, outs };
    }
    const { sql, vars } = this.hostVars(text, line);
    return { ...node, kind: 'EXEC', sql, ins: vars };
  }

  // ---------------------------------------------------------------- final checks
  resolveProcRefs() {
    const names = new Set((this.paras || []).map((p) => p.name));
    for (const r of this.procRefs) {
      if (!names.has(r.name)) this.diag(r.line, 'S', `Procedure-name "${r.name}" was not defined.`);
    }
    const seen = new Set();
    for (const p of this.paras || []) {
      const key = (p.section || '') + '/' + p.name;
      if (p.name && !p.isSection && seen.has(key)) this.diag(p.line, 'W', `Paragraph "${p.name}" was defined more than once.`);
      seen.add(key);
    }
  }

  build() {
    const items = this.items.map((it) => {
      const o = {
        name: it.name, level: it.level, parent: it.parent, root: it.root, off: it.off ?? 0, size: it.size ?? 0,
        cat: it.cat, section: it.section,
      };
      if (it.children.length) o.children = it.children;
      if (it.cat === '9' || it.cat === 'E') { o.digits = it.digits; o.scale = it.scale; o.signed = it.signed; }
      if (it.signSep) o.signSep = true;
      if (it.signLead) o.signLead = true;
      if (it.cat === 'E') o.pic = it.pic;
      if (it.usage !== 'DISPLAY') o.usage = it.usage;
      if (it.occurs) o.occurs = it.occurs;
      if (it.dims?.length) o.dims = it.dims;
      if (it.value) o.value = it.value;
      if (it.level === 88) o.conds = it.conds;
      if (it.condItems) o.condItems = it.condItems;
      if (it.rootOff !== undefined) o.rootOff = it.rootOff;
      if (it.justified) o.justified = true;
      if (it.bwz) o.bwz = true;
      if (it.depending !== undefined) o.depending = it.depending;
      if (it.indexNames) o.indexNames = it.indexNames;
      if (it.isIndex) o.isIndex = true;
      if (it.redefines !== undefined) o.redefines = it.redefines;
      if (it.fd) o.fd = it.fd;
      return o;
    });
    const sections = {};
    const paras = this.paras || [];
    paras.forEach((p, i) => {
      if (p.isSection) {
        let end = i;
        while (end + 1 < paras.length && !paras[end + 1].isSection) end++;
        sections[p.name] = [i, end];
      }
    });
    return {
      id: this.programId,
      items,
      wsSize: this.wsSize,
      files: this.files,
      paras: paras.map((p) => ({ name: p.name, section: p.section, isSection: !!p.isSection, sentences: p.sentences, line: p.line })),
      sections,
      using: this.using || [],
      cursors: this.cursors,
    };
  }
}
