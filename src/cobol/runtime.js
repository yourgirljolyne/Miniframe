// COBOL runtime: executes a compiled program against a byte-addressed storage model.
import * as D from './decimal.js';
import { encodeZoned, decodeZoned, editNumber, deEdit, isValidZoned } from './picture.js';
import { Abend, z2 } from '../util.js';

class GoTo { constructor(idx) { this.idx = idx; } }
class StopRun {}
class Goback {}
class NextSentence {}
class ExitPerform { constructor(cycle) { this.cycle = cycle; } }
class ExitPara {}

const FIG_CHAR = { SPACE: ' ', ZERO: '0', HIGH: '\xff', LOW: '\x00', QUOTE: '"' };

function fill(pattern, len) {
  if (!pattern.length) pattern = ' ';
  let s = '';
  while (s.length < len) s += pattern;
  return s.slice(0, len);
}

export class CobolProgram {
  /**
   * env: { openFile(dd, mode, recSize), display(text, upon), acceptLine(), db, loadProgram(name),
   *        counter: {n}, maxSteps, programs: Map, parm }
   */
  constructor(prog, env) {
    this.p = prog;
    this.env = env;
    this.items = prog.items;
    this.buf = Buffer.alloc(prog.wsSize, 0);
    this.bind = new Map();
    this.items.forEach((it, i) => {
      if (it.parent === -1 && it.level !== 88 && it.section !== 'LK') this.bind.set(i, { buf: this.buf, base: it.rootOff });
    });
    this.paraIdx = new Map();
    prog.paras.forEach((p, i) => { if (!this.paraIdx.has(p.name)) this.paraIdx.set(p.name, i); });
    this.fstate = {};
    this.cursorState = {};
    this.byName = new Map();
    this.items.forEach((it, i) => { if (!this.byName.has(it.name)) this.byName.set(it.name, i); });
    this.initValues();
  }

  // ------------------------------------------------------------------ storage
  initValues() {
    this.items.forEach((it, i) => {
      if (!it.value || it.level === 88 || it.section === 'LK' || it.fd) return;
      for (const off of this.allOffsets(i)) this.storeLiteral(it, off, it.value);
    });
  }

  /** Every absolute offset of an item (all occurrences of any enclosing OCCURS). */
  allOffsets(ix) {
    const it = this.items[ix];
    const b = this.bind.get(it.root);
    if (!b) return [];
    let offs = [b.base + it.off];
    for (const d of it.dims || []) {
      const next = [];
      for (const o of offs) for (let k = 0; k < d.n; k++) next.push(o + k * d.stride);
      offs = next;
    }
    return offs;
  }

  storeLiteral(it, off, lit) {
    const loc = { buf: this.buf, off, len: it.size, it };
    this.moveValue(loc, this.litValue(lit, it));
  }

  litValue(lit) {
    if (lit.k === 'num') return { t: 'n', d: D.parseDec(lit.v), text: lit.v };
    if (lit.k === 'str') return { t: 's', s: lit.s };
    return { t: 'fig', f: lit.f, s: lit.s };
  }

  addr(ref) {
    let it = this.items[ref.item];
    if (it.level === 88) it = this.items[it.parent];
    const b = this.bind.get(it.root);
    if (!b) throw new Abend('S0C4', `PROTECTION EXCEPTION - LINKAGE ITEM ${it.name} WAS NOT PASSED BY THE CALLER`);
    let off = b.base + it.off;
    if (it.dims) {
      const subs = ref.subs || [];
      if (subs.length !== it.dims.length) {
        if (subs.length === 0) throw new Abend('U4038', `IGZ0006S THE REFERENCE TO TABLE ${it.name} HAS NO SUBSCRIPT`);
        throw new Abend('U4038', `IGZ0006S THE REFERENCE TO TABLE ${it.name} HAS THE WRONG NUMBER OF SUBSCRIPTS`);
      }
      it.dims.forEach((d, i) => {
        const s = this.int(subs[i]);
        if (s < 1 || s > d.n) throw new Abend('U4038', `IGZ0006S THE REFERENCE TO TABLE ${it.name} BY SUBSCRIPT ${s} WAS OUT OF RANGE (1-${d.n})`);
        off += (s - 1) * d.stride;
      });
    }
    let len = it.size;
    if (ref.rm) {
      const s = this.int(ref.rm.s);
      const l = ref.rm.l ? this.int(ref.rm.l) : len - s + 1;
      if (s < 1 || s > len || l < 1 || s + l - 1 > len) throw new Abend('U4038', `IGZ0006S REFERENCE MODIFICATION ${it.name}(${s}:${l}) WAS OUT OF RANGE`);
      return { buf: b.buf, off: off + s - 1, len: l, it, rm: true };
    }
    return { buf: b.buf, off, len, it, rm: false };
  }

  read(loc) { return loc.buf.toString('latin1', loc.off, loc.off + loc.len); }
  write(loc, s) { loc.buf.write(s.padEnd(loc.len, ' ').slice(0, loc.len), loc.off, loc.len, 'latin1'); }
  cat(loc) { return loc.rm ? 'X' : loc.it.cat; }

  // ------------------------------------------------------------------ values
  /** Evaluate an operand to {t:'n',d} | {t:'s',s} | {t:'fig'} */
  val(op) {
    switch (op.k) {
      case 'num': return { t: 'n', d: op._d || (op._d = D.parseDec(op.v)), text: op.v };
      case 'str': return { t: 's', s: op.s };
      case 'fig': return { t: 'fig', f: op.f, s: op.s };
      case 'ref': {
        const loc = this.addr(op);
        const c = this.cat(loc);
        if (c === '9') return { t: 'n', d: decodeZoned(this.read(loc), loc.it, loc.it.name), raw: this.read(loc) };
        return { t: 's', s: this.read(loc), loc };
      }
      case 'len': return { t: 'n', d: new D.Dec(this.addr(op.ref).len, 0) };
      case 'fn': return this.fn(op);
      default: return { t: 'n', d: this.num(op) };
    }
  }

  num(op) {
    switch (op.k) {
      case 'num': return op._d || (op._d = D.parseDec(op.v));
      case 'bin': {
        const a = this.num(op.a), b = this.num(op.b);
        switch (op.op) {
          case '+': return D.add(a, b);
          case '-': return D.sub(a, b);
          case '*': return D.mul(a, b);
          case '/': return D.div(a, b);
          case '**': return D.pow(a, b);
        }
        break;
      }
      case 'neg': return D.neg(this.num(op.a));
      case 'ref': {
        const loc = this.addr(op);
        const c = this.cat(loc);
        const s = this.read(loc);
        if (c === '9') return decodeZoned(s, loc.it, loc.it.name);
        if (c === 'E') return deEdit(s);
        const d = D.parseDec(s.trim());
        if (!d || !/^\d+$/.test(s.trim())) throw new Abend('S0C7', `DATA EXCEPTION - ${loc.it.name} DOES NOT CONTAIN A VALID NUMBER`);
        return d;
      }
    }
    const v = this.val(op);
    if (v.t === 'n') return v.d;
    if (v.t === 'fig') return D.ZERO;
    const d = D.parseDec(v.s.trim());
    if (!d) throw new Abend('S0C7', 'DATA EXCEPTION - NONNUMERIC VALUE USED IN ARITHMETIC');
    return d;
  }

  int(op) { return Number(D.intPart(this.num(op))); }

  str(op) {
    const v = this.val(op);
    return this.valStr(v);
  }

  valStr(v, len = 1) {
    if (v.t === 's') return v.s;
    if (v.t === 'n') return v.raw ?? v.text ?? D.decToString(v.d);
    if (v.f === 'ALL') return v.s;
    return FIG_CHAR[v.f] ?? ' ';
  }

  // ------------------------------------------------------------------ MOVE
  move(srcOp, dstRef) {
    const loc = this.addr(dstRef);
    if (srcOp.k === 'ref') {
      const sloc = this.addr(srcOp);
      const sc = this.cat(sloc);
      const raw = this.read(sloc);
      if (sc === '9') {
        if (!isValidZoned(raw, sloc.it)) {
          // garbage moves as bytes, as it would on the real machine
          if (this.cat(loc) === '9') return this.write(loc, raw.padStart(loc.len, '0').slice(-loc.len));
          return this.moveValue(loc, { t: 's', s: raw });
        }
        return this.moveValue(loc, { t: 'n', d: decodeZoned(raw, sloc.it), raw, srcItem: sloc.it });
      }
      if (sc === 'E') return this.moveValue(loc, { t: 's', s: raw, edited: true });
      return this.moveValue(loc, { t: 's', s: raw });
    }
    return this.moveValue(loc, this.val(srcOp));
  }

  moveValue(loc, v) {
    const c = this.cat(loc);
    const it = loc.it;
    if (c === '9' || c === 'E') {
      if (v.t === 'fig') {
        if (v.f === 'ZERO') return this.storeNumLoc(loc, D.ZERO);
        return this.write(loc, fill(v.f === 'ALL' ? v.s : FIG_CHAR[v.f], loc.len));
      }
      if (v.t === 's') {
        if (v.edited) return this.storeNumLoc(loc, deEdit(v.s));
        if (c === 'E') return this.storeNumLoc(loc, D.parseDec(v.s.trim()) || deEdit(v.s));
        // alphanumeric to numeric: the characters are treated as an unsigned integer
        const intDigits = it.digits - it.scale;
        let s = v.s.slice(-intDigits).padStart(intDigits, '0') + '0'.repeat(it.scale);
        if (it.signSep) s = it.signLead ? '+' + s : s + '+';
        return this.write(loc, s);
      }
      return this.storeNumLoc(loc, v.d);
    }
    // alphanumeric / group receiving
    let s;
    if (v.t === 'fig') return this.write(loc, fill(v.f === 'ALL' ? v.s : FIG_CHAR[v.f], loc.len));
    if (v.t === 'n') {
      if (v.srcItem) s = encodeZoned(D.abs(v.d), { digits: v.srcItem.digits, scale: v.srcItem.scale, signed: false });
      else s = v.text !== undefined ? v.text.replace(/^[+-]/, '') : D.decToString(D.abs(v.d));
    } else s = v.s;
    if (it.justified && !loc.rm && c !== 'G') s = s.length >= loc.len ? s.slice(s.length - loc.len) : s.padStart(loc.len, ' ');
    this.write(loc, s);
  }

  storeNumLoc(loc, d, round = false) {
    const it = loc.it;
    if (this.cat(loc) === 'E') {
      const r = D.rescale(d, it.scale, round);
      return this.write(loc, editNumber(it.pic, D.truncHigh(r, it.digits - it.scale), it.bwz));
    }
    if (this.cat(loc) !== '9') return this.write(loc, D.decToString(d));
    let r = D.rescale(d, it.scale, round);
    r = D.truncHigh(r, it.digits - it.scale);
    if (!it.signed && r.v < 0n) r = D.neg(r);
    this.write(loc, encodeZoned(r, it));
  }

  /** Store an arithmetic result; returns false on size error (when checking). */
  storeResult(tgt, d, check) {
    const loc = this.addr(tgt.ref);
    const it = loc.it;
    if (check && (it.cat === '9' || it.cat === 'E')) {
      const r = D.rescale(d, it.scale, tgt.round);
      if (!D.fits(r, it.digits - it.scale)) return false;
    }
    this.storeNumLoc(loc, d, tgt.round);
    return true;
  }

  // ------------------------------------------------------------------ conditions
  cond(c) {
    switch (c.k) {
      case 'and': return this.cond(c.a) && this.cond(c.b);
      case 'or': return this.cond(c.a) || this.cond(c.b);
      case 'not': return !this.cond(c.a);
      case 'cn': return this.condName(c.ref);
      case 'rel': return this.compare(c.a, c.op, c.b);
      case 'cls': {
        const v = this.classTest(c.a, c.cls);
        return c.not ? !v : v;
      }
      case 'sgn': {
        const s = D.sign(this.num(c.a));
        const v = c.s === 'POSITIVE' ? s > 0 : c.s === 'NEGATIVE' ? s < 0 : s === 0;
        return c.not ? !v : v;
      }
    }
    return false;
  }

  condName(ref) {
    const it88 = this.items[ref.item];
    const loc = this.addr(ref);
    const owner = loc.it;
    const isNum = owner.cat === '9';
    const cur = isNum ? (isValidZoned(this.read(loc), owner) ? decodeZoned(this.read(loc), owner) : null) : this.read(loc);
    for (const [lo, hi] of it88.conds) {
      if (isNum && cur !== null) {
        const l = this.litNum(lo);
        if (hi) { if (D.cmp(cur, l) >= 0 && D.cmp(cur, this.litNum(hi)) <= 0) return true; }
        else if (D.cmp(cur, l) === 0) return true;
      } else {
        const l = this.litStr(lo, loc.len);
        if (hi) { const h = this.litStr(hi, loc.len); if (cur >= l && cur <= h) return true; }
        else if (cur === l) return true;
      }
    }
    return false;
  }

  litNum(l) { return l.k === 'num' ? D.parseDec(l.v) : D.ZERO; }
  litStr(l, len) {
    if (l.k === 'str') return l.s.padEnd(len, ' ').slice(0, len);
    if (l.k === 'num') return l.v.padStart(len, '0');
    return fill(l.f === 'ALL' ? l.s : FIG_CHAR[l.f], len);
  }

  isNumericOp(op) {
    if (op.k === 'num' || op.k === 'bin' || op.k === 'neg' || op.k === 'len') return true;
    if (op.k === 'ref') { const it = this.items[op.item]; return !op.rm && it.cat === '9'; }
    if (op.k === 'fn') return !['UPPER-CASE', 'LOWER-CASE', 'REVERSE', 'TRIM', 'CURRENT-DATE', 'WHEN-COMPILED', 'CHAR', 'CONCATENATE'].includes(op.name);
    return false;
  }

  compare(a, op, b) {
    let r;
    const aFig = a.k === 'fig', bFig = b.k === 'fig';
    if ((this.isNumericOp(a) || (aFig && a.f === 'ZERO')) && (this.isNumericOp(b) || (bFig && b.f === 'ZERO')) && !(aFig && bFig)) {
      r = D.cmp(this.num(a), this.num(b));
    } else {
      let sa = aFig ? null : this.cmpStr(a);
      let sb = bFig ? null : this.cmpStr(b);
      if (sa === null) sa = fill(a.f === 'ALL' ? a.s : FIG_CHAR[a.f], sb.length || 1);
      if (sb === null) sb = fill(b.f === 'ALL' ? b.s : FIG_CHAR[b.f], sa.length || 1);
      const n = Math.max(sa.length, sb.length);
      sa = sa.padEnd(n, ' ');
      sb = sb.padEnd(n, ' ');
      r = sa < sb ? -1 : sa > sb ? 1 : 0;
    }
    switch (op) {
      case '=': return r === 0;
      case '<>': return r !== 0;
      case '<': return r < 0;
      case '>': return r > 0;
      case '<=': return r <= 0;
      case '>=': return r >= 0;
    }
    return false;
  }

  cmpStr(op) {
    if (op.k === 'num') return op.v.replace(/^[+-]/, '');
    const v = this.val(op);
    if (v.t === 'n') return v.raw ?? D.decToString(D.abs(v.d));
    return this.valStr(v);
  }

  classTest(op, cls) {
    if (op.k !== 'ref') return false;
    const loc = this.addr(op);
    const s = this.read(loc);
    if (cls === 'NUMERIC') {
      if (this.cat(loc) === '9') return isValidZoned(s, loc.it);
      return /^\d+$/.test(s);
    }
    if (cls === 'ALPHABETIC') return /^[A-Za-z ]*$/.test(s);
    if (cls === 'ALPHABETIC-UPPER') return /^[A-Z ]*$/.test(s);
    if (cls === 'ALPHABETIC-LOWER') return /^[a-z ]*$/.test(s);
    return false;
  }

  // ------------------------------------------------------------------ intrinsic functions
  fn(op) {
    const a = op.args;
    const S = (i) => this.str(a[i]);
    const N = (i) => this.num(a[i]);
    let r;
    switch (op.name) {
      case 'CURRENT-DATE': case 'WHEN-COMPILED': {
        const d = new Date();
        const tz = -d.getTimezoneOffset();
        r = { t: 's', s: `${d.getFullYear()}${z2(d.getMonth() + 1)}${z2(d.getDate())}${z2(d.getHours())}${z2(d.getMinutes())}${z2(d.getSeconds())}${z2(Math.floor(d.getMilliseconds() / 10))}${tz >= 0 ? '+' : '-'}${z2(Math.floor(Math.abs(tz) / 60))}${z2(Math.abs(tz) % 60)}` };
        break;
      }
      case 'UPPER-CASE': r = { t: 's', s: S(0).toUpperCase() }; break;
      case 'LOWER-CASE': r = { t: 's', s: S(0).toLowerCase() }; break;
      case 'REVERSE': r = { t: 's', s: [...S(0)].reverse().join('') }; break;
      case 'TRIM': {
        let s = S(0);
        s = op.mode === 'LEADING' ? s.replace(/^ +/, '') : op.mode === 'TRAILING' ? s.replace(/ +$/, '') : s.trim();
        r = { t: 's', s };
        break;
      }
      case 'LENGTH': {
        const x = a[0];
        const len = x.k === 'ref' ? this.addr(x).len : this.str(x).length;
        r = { t: 'n', d: new D.Dec(len, 0) };
        break;
      }
      case 'NUMVAL': case 'NUMVAL-C': {
        const s = S(0).replace(/[$,\s]/g, '');
        const neg = /-|CR|DB/i.test(s);
        const d = D.parseDec(s.replace(/[^0-9.]/g, '') || '0') || D.ZERO;
        r = { t: 'n', d: neg ? D.neg(d) : d };
        break;
      }
      case 'INTEGER': {
        const d = N(0);
        let ip = D.rescale(d, 0);
        if (d.v < 0n && D.cmp(ip, d) !== 0) ip = D.sub(ip, D.ONE);
        r = { t: 'n', d: ip };
        break;
      }
      case 'INTEGER-PART': r = { t: 'n', d: D.rescale(N(0), 0) }; break;
      case 'ABS': r = { t: 'n', d: D.abs(N(0)) }; break;
      case 'MOD': {
        const x = D.rescale(N(0), 0).v, y = D.rescale(N(1), 0).v;
        if (y === 0n) throw new Abend('S0CB', 'DECIMAL DIVIDE EXCEPTION IN FUNCTION MOD');
        r = { t: 'n', d: new D.Dec(((x % y) + y) % y, 0) };
        break;
      }
      case 'REM': {
        const x = N(0), y = N(1);
        const q = D.rescale(D.div(x, y), 0);
        r = { t: 'n', d: D.sub(x, D.mul(q, y)) };
        break;
      }
      case 'MAX': case 'MIN': case 'SUM': case 'MEAN': {
        if (op.name !== 'SUM' && op.name !== 'MEAN' && !a.every((x) => this.isNumericOp(x))) {
          const vals = a.map((x) => this.str(x));
          r = { t: 's', s: vals.reduce((m, v) => (op.name === 'MAX' ? (v > m ? v : m) : (v < m ? v : m))) };
          break;
        }
        const vals = a.map((x) => this.num(x));
        if (op.name === 'SUM' || op.name === 'MEAN') {
          let s = vals.reduce((m, v) => D.add(m, v), D.ZERO);
          if (op.name === 'MEAN') s = D.div(s, new D.Dec(vals.length, 0));
          r = { t: 'n', d: s };
        } else r = { t: 'n', d: vals.reduce((m, v) => ((op.name === 'MAX' ? D.cmp(v, m) > 0 : D.cmp(v, m) < 0) ? v : m)) };
        break;
      }
      case 'SQRT': r = { t: 'n', d: D.fromNumber(Math.sqrt(D.toNumber(N(0)))) }; break;
      case 'RANDOM': r = { t: 'n', d: D.fromNumber(Math.random()) }; break;
      case 'PI': r = { t: 'n', d: D.parseDec('3.14159265358979323846') }; break;
      case 'E': r = { t: 'n', d: D.parseDec('2.71828182845904523536') }; break;
      case 'FACTORIAL': { let f = 1n; for (let i = 2n; i <= BigInt(this.int(a[0])); i++) f *= i; r = { t: 'n', d: new D.Dec(f, 0) }; break; }
      case 'ORD': r = { t: 'n', d: new D.Dec(S(0).charCodeAt(0) + 1, 0) }; break;
      case 'CHAR': r = { t: 's', s: String.fromCharCode(this.int(a[0]) - 1) }; break;
      case 'CONCATENATE': r = { t: 's', s: a.map((x) => this.str(x)).join('') }; break;
      case 'INTEGER-OF-DATE': {
        const v = String(this.int(a[0])).padStart(8, '0');
        const t = Date.UTC(+v.slice(0, 4), +v.slice(4, 6) - 1, +v.slice(6, 8));
        r = { t: 'n', d: new D.Dec(Math.round((t - Date.UTC(1600, 11, 31)) / 86400000), 0) };
        break;
      }
      case 'DATE-OF-INTEGER': {
        const t = new Date(Date.UTC(1600, 11, 31) + this.int(a[0]) * 86400000);
        r = { t: 'n', d: new D.Dec(t.getUTCFullYear() * 10000 + (t.getUTCMonth() + 1) * 100 + t.getUTCDate(), 0) };
        break;
      }
      case 'DAY-OF-INTEGER': {
        const t = new Date(Date.UTC(1600, 11, 31) + this.int(a[0]) * 86400000);
        const start = Date.UTC(t.getUTCFullYear(), 0, 0);
        r = { t: 'n', d: new D.Dec(t.getUTCFullYear() * 1000 + Math.round((t - start) / 86400000), 0) };
        break;
      }
      default:
        throw new Abend('U4038', `FUNCTION ${op.name} IS NOT SUPPORTED`);
    }
    if (op.rm && r.t === 's') {
      const s = this.int(op.rm.s);
      const l = op.rm.l ? this.int(op.rm.l) : r.s.length - s + 1;
      r = { t: 's', s: r.s.substr(s - 1, l) };
    }
    return r;
  }

  // ------------------------------------------------------------------ execution
  tick(s) {
    const c = this.env.counter;
    if (++c.n > this.env.maxSteps) {
      throw new Abend('S322', `TIME LIMIT EXCEEDED - PROGRAM ${this.p.id} EXECUTED MORE THAN ${this.env.maxSteps} STATEMENTS`);
    }
  }

  /** Run as the main program. Returns the RETURN-CODE. */
  run() {
    if (this.p.using.length) this.bindParm(this.env.parm || '');
    try { this.runRange(0, this.p.paras.length - 1); } catch (e) {
      if (!(e instanceof StopRun) && !(e instanceof Goback)) throw e;
    }
    this.closeAll();
    return this.returnCode();
  }

  /** Run as a called subprogram. Returns 'STOP' if the run unit must end. */
  call() {
    try { this.runRange(0, this.p.paras.length - 1); } catch (e) {
      if (e instanceof Goback) return 'BACK';
      if (e instanceof StopRun) return 'STOP';
      throw e;
    }
    return 'BACK';
  }

  returnCode() {
    const ix = this.byName.get('RETURN-CODE');
    return Number(D.intPart(decodeZoned(this.read(this.addr({ item: ix })), this.items[ix])));
  }

  setReturnCode(n) { this.storeNumLoc(this.addr({ item: this.byName.get('RETURN-CODE') }), new D.Dec(n, 0)); }

  bindParm(parm) {
    const root = this.p.using[0];
    const it = this.items[root];
    const buf = Buffer.alloc(Math.max(it.size, 2 + parm.length), 0x20);
    this.bind.set(root, { buf, base: 0 });
    const kids = it.children || [];
    if (kids.length >= 1 && this.items[kids[0]].cat === '9') {
      const lenIt = this.items[kids[0]];
      buf.write(encodeZoned(new D.Dec(parm.length, 0), lenIt), lenIt.off, lenIt.size, 'latin1');
      const start = kids[1] !== undefined ? this.items[kids[1]].off : lenIt.off + lenIt.size;
      buf.write(parm, start, 'latin1');
    } else buf.write(parm, 0, 'latin1');
  }

  runRange(start, end) {
    let i = start;
    const paras = this.p.paras;
    while (i < paras.length) {
      try {
        this.execPara(i);
      } catch (e) {
        if (e instanceof GoTo) { i = e.idx; continue; }
        throw e;
      }
      if (i === end) return;
      i++;
    }
  }

  execPara(i) {
    for (const sentence of this.p.paras[i].sentences) {
      try {
        this.execList(sentence);
      } catch (e) {
        if (e instanceof NextSentence) continue;
        if (e instanceof ExitPara) return;
        throw e;
      }
    }
  }

  execList(list) {
    if (!list) return;
    for (const s of list) {
      this.tick();
      try {
        this.exec(s);
      } catch (e) {
        if (e instanceof Abend && !e.line) { e.line = s.line; e.program = this.p.id; }
        throw e;
      }
    }
  }

  procRange(name, thru) {
    const sec = this.p.sections[name];
    const start = sec ? sec[0] : this.paraIdx.get(name);
    let end = sec ? sec[1] : start;
    if (thru) {
      const s2 = this.p.sections[thru];
      end = s2 ? s2[1] : this.paraIdx.get(thru);
    }
    return [start, end];
  }

  exec(s) {
    switch (s.op) {
      case 'MOVE':
        if (s.corr) return this.moveCorr(s.src, s.dst);
        for (const d of s.dst) this.move(s.src, d);
        return;
      case 'DISPLAY': {
        const text = s.items.map((op) => this.displayStr(op)).join('');
        this.env.display(text, s.upon, s.noAdv);
        return;
      }
      case 'ACCEPT': return this.accept(s);
      case 'ADD': case 'SUBTRACT': case 'MULTIPLY': case 'DIVIDE': case 'COMPUTE':
        return this.arith(s);
      case 'IF':
        if (this.cond(s.cond)) this.execList(s.then); else this.execList(s.else);
        return;
      case 'EVALUATE': return this.evaluate(s);
      case 'PERFORM': return this.perform(s);
      case 'GOTO': {
        let target = s.targets[0];
        if (s.depending) {
          const k = this.int(s.depending);
          if (k < 1 || k > s.targets.length) return;
          target = s.targets[k - 1];
        }
        throw new GoTo(this.procRange(target)[0]);
      }
      case 'STOP': throw new StopRun();
      case 'GOBACK': throw new Goback();
      case 'CONTINUE': return;
      case 'NEXTSENT': throw new NextSentence();
      case 'EXITPERFORM': throw new ExitPerform(s.cycle);
      case 'EXITPARA': case 'EXITSECTION': throw new ExitPara();
      case 'OPEN': return this.open(s);
      case 'CLOSE': for (const f of s.files) this.closeFile(f); return;
      case 'READ': return this.readFile(s);
      case 'WRITE': return this.writeFile(s);
      case 'REWRITE': return this.rewriteFile(s);
      case 'INITIALIZE': for (const r of s.refs) this.initialize(r, s.replacing); return;
      case 'STRING': return this.stringStmt(s);
      case 'UNSTRING': return this.unstring(s);
      case 'INSPECT': return this.inspect(s);
      case 'SET': return this.set(s);
      case 'SEARCH': return this.search(s);
      case 'CALL': return this.callStmt(s);
      case 'CANCEL': for (const p of s.progs) this.env.programs.delete(this.str(p).trim().toUpperCase()); return;
      case 'SQL': return this.sql(s);
      default: throw new Abend('U4038', `UNSUPPORTED STATEMENT ${s.op}`);
    }
  }

  displayStr(op) {
    if (op.k === 'num') return op.v;
    if (op.k === 'fig') return op.f === 'ALL' ? op.s : FIG_CHAR[op.f];
    if (op.k === 'ref') return this.read(this.addr(op));
    const v = this.val(op);
    if (v.t === 'n') return D.decToString(v.d);
    return this.valStr(v);
  }

  accept(s) {
    const loc = this.addr(s.dst);
    const d = new Date();
    const jday = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 86400000);
    const numeric = (n) => this.moveValue(loc, { t: 'n', d: D.parseDec(n), text: n });
    switch (s.from) {
      case 'DATE': return numeric(String(d.getFullYear()).slice(2) + z2(d.getMonth() + 1) + z2(d.getDate()));
      case 'DATE8': return numeric(d.getFullYear() + z2(d.getMonth() + 1) + z2(d.getDate()));
      case 'DAY': return numeric(String(d.getFullYear()).slice(2) + String(jday).padStart(3, '0'));
      case 'DAY7': return numeric(d.getFullYear() + String(jday).padStart(3, '0'));
      case 'TIME': return numeric(z2(d.getHours()) + z2(d.getMinutes()) + z2(d.getSeconds()) + z2(Math.floor(d.getMilliseconds() / 10)));
      case 'DAY-OF-WEEK': return numeric(String(((d.getDay() + 6) % 7) + 1));
      default: {
        const line = this.env.acceptLine();
        this.moveValue(loc, { t: 's', s: line === null ? ' '.repeat(loc.len) : line });
      }
    }
  }

  arith(s) {
    const check = !!(s.onSize || s.notOnSize);
    let ok = true;
    try {
      const results = []; // [target, value]
      switch (s.op) {
        case 'ADD': {
          const sum = s.srcs.reduce((m, x) => D.add(m, this.num(x)), D.ZERO);
          if (s.giving) for (const g of s.giving) results.push([g, sum]);
          else for (const t of s.tos) results.push([t, D.add(this.num(t.ref), sum)]);
          break;
        }
        case 'SUBTRACT': {
          const sum = s.srcs.reduce((m, x) => D.add(m, this.num(x)), D.ZERO);
          if (s.giving) for (const g of s.giving) results.push([g, D.sub(this.num(s.minuend), sum)]);
          else for (const t of s.tos) results.push([t, D.sub(this.num(t.ref), sum)]);
          break;
        }
        case 'MULTIPLY': {
          const a = this.num(s.a);
          if (s.giving) { const r = D.mul(a, this.num(s.b)); for (const g of s.giving) results.push([g, r]); }
          else for (const t of s.tos) results.push([t, D.mul(a, this.num(t.ref))]);
          break;
        }
        case 'DIVIDE': {
          const a = this.num(s.a);
          if (s.giving) {
            const [dividend, divisor] = s.divisorFirst ? [this.num(s.b), a] : [a, this.num(s.b)];
            const q = D.div(dividend, divisor);
            for (const g of s.giving) results.push([g, q]);
            if (s.remainder) {
              const g = s.giving[0];
              const git = this.addr(g.ref).it;
              const qt = D.rescale(q, git.scale ?? 0);
              results.push([{ ref: s.remainder }, D.sub(dividend, D.mul(qt, divisor))]);
            }
          } else for (const t of s.tos) results.push([t, D.div(this.num(t.ref), a)]);
          break;
        }
        case 'COMPUTE': {
          const v = this.num(s.expr);
          for (const t of s.tgts) results.push([t, v]);
          break;
        }
      }
      for (const [t, v] of results) if (!this.storeResult(t, v, check)) ok = false;
    } catch (e) {
      if (e instanceof D.DivideByZero) {
        if (!check) throw new Abend('S0CB', 'DECIMAL DIVIDE EXCEPTION - DIVISION BY ZERO');
        ok = false;
      } else throw e;
    }
    if (check) this.execList(ok ? s.notOnSize : s.onSize);
  }

  evaluate(s) {
    const subj = s.subjects.map((x) => (x.kind === 'expr' ? x : x));
    for (const w of s.whens) {
      for (const objs of w.conds) {
        let all = true;
        for (let i = 0; i < objs.length && all; i++) all = this.whenMatch(subj[i] || subj[0], objs[i]);
        if (all) { this.execList(w.body); return; }
      }
    }
    if (s.other) this.execList(s.other);
  }

  whenMatch(subj, o) {
    if (o.any) return true;
    if (subj.kind === 'TRUE' || subj.kind === 'FALSE') {
      const want = subj.kind === 'TRUE';
      const v = o.cond ? this.cond(o.cond) : o.bool;
      return v === want;
    }
    let r;
    if (o.thru) r = this.compare(o.val, '<=', subj.e) && this.compare(subj.e, '<=', o.thru);
    else r = this.compare(subj.e, '=', o.val);
    return o.not ? !r : r;
  }

  perform(s) {
    const body = s.proc !== undefined
      ? (() => { const [a, b] = this.procRange(s.proc, s.thru); this.runRange(a, b); })
      : () => this.execList(s.body);
    const once = () => {
      try { body(); } catch (e) {
        if (e instanceof ExitPerform) return e.cycle ? 'cycle' : 'exit';
        throw e;
      }
      return null;
    };
    if (s.times) {
      const n = this.int(s.times);
      for (let i = 0; i < n; i++) if (once() === 'exit') return;
      return;
    }
    if (s.until) {
      if (s.test === 'AFTER') { do { if (once() === 'exit') return; } while (!this.cond(s.until)); }
      else while (!this.cond(s.until)) if (once() === 'exit') return;
      return;
    }
    if (s.varying) {
      const vary = (lvl) => {
        const v = s.varying[lvl];
        this.storeNumLoc(this.addr(v.ref), this.num(v.from));
        for (;;) {
          if (s.test !== 'AFTER' && this.cond(v.until)) return true;
          if (lvl + 1 < s.varying.length) { if (!vary(lvl + 1)) return false; }
          else if (once() === 'exit') return false;
          if (s.test === 'AFTER' && this.cond(v.until)) return true;
          this.storeNumLoc(this.addr(v.ref), D.add(this.num(v.ref), this.num(v.by)));
        }
      };
      vary(0);
      return;
    }
    once();
  }

  // ------------------------------------------------------------------ file I/O
  setStatus(fname, code) {
    const f = this.p.files[fname];
    if (f.status !== undefined && f.status !== null) this.moveValue(this.addr({ item: f.status }), { t: 's', s: code });
    return f.status !== undefined && f.status !== null;
  }

  ioError(fname, code, what) {
    const has = this.setStatus(fname, code);
    if (!has) throw new Abend('U4038', `IGZ0${what === 'OPEN' ? '035' : '020'}S AN UNSUCCESSFUL ${what} OF FILE ${fname} IN PROGRAM ${this.p.id} OCCURRED. FILE STATUS ${code}`);
  }

  open(s) {
    for (const { mode, files } of s.modes) {
      for (const name of files) {
        const f = this.p.files[name];
        const st = this.fstate[name];
        if (st?.open) { this.ioError(name, '41', 'OPEN'); continue; }
        let handle = null;
        try { handle = this.env.openFile(f.dd, mode, f.recSize); } catch (e) { if (e instanceof Abend) throw e; handle = null; }
        if (!handle) { this.ioError(name, '35', 'OPEN'); continue; }
        this.fstate[name] = { open: true, mode, handle, eof: false };
        this.setStatus(name, '00');
      }
    }
  }

  closeFile(name) {
    const st = this.fstate[name];
    if (!st?.open) { this.ioError(name, '42', 'CLOSE'); return; }
    st.handle.close();
    st.open = false;
    this.setStatus(name, '00');
  }

  closeAll() {
    for (const st of Object.values(this.fstate)) if (st.open) { st.handle.close(); st.open = false; }
  }

  recLoc(fname) {
    const f = this.p.files[fname];
    const it = this.items[f.records[0]];
    return { buf: this.buf, off: it.rootOff, len: f.recSize, it: { ...it, cat: 'X' }, rm: false };
  }

  readFile(s) {
    const st = this.fstate[s.file];
    if (!st?.open || (st.mode !== 'INPUT' && st.mode !== 'I-O')) { this.ioError(s.file, '47', 'READ'); return; }
    if (st.eof) { this.ioError(s.file, '46', 'READ'); return; }
    const rec = st.handle.read();
    if (rec === null) {
      st.eof = true;
      const has = this.setStatus(s.file, '10');
      if (!s.atEnd && !has) throw new Abend('U4038', `IGZ0020S A READ BEYOND END OF FILE ${s.file} WAS ATTEMPTED WITHOUT AN AT END PHRASE`);
      this.execList(s.atEnd);
      return;
    }
    const loc = this.recLoc(s.file);
    this.write(loc, rec);
    this.setStatus(s.file, '00');
    if (s.into) this.moveValue(this.addr(s.into), { t: 's', s: this.read(this.addrOfItem(this.p.files[s.file].records[0])) });
    this.execList(s.notAtEnd);
  }

  addrOfItem(ix) { return this.addr({ k: 'ref', item: ix }); }

  writeFile(s) {
    const st = this.fstate[s.file];
    if (!st?.open || !['OUTPUT', 'EXTEND'].includes(st.mode)) { this.ioError(s.file, '48', 'WRITE'); return; }
    if (s.from) this.move(s.from, { k: 'ref', item: s.rec });
    const loc = this.addrOfItem(s.rec);
    if (s.adv === 'AFTER' && s.lines && s.lines !== 'PAGE') {
      const n = this.int(s.lines);
      for (let i = 1; i < n; i++) st.handle.write('');
    }
    st.handle.write(this.read(loc));
    if (s.adv === 'BEFORE' && s.lines && s.lines !== 'PAGE') {
      const n = this.int(s.lines);
      for (let i = 1; i < n; i++) st.handle.write('');
    }
    this.setStatus(s.file, '00');
  }

  rewriteFile(s) {
    const st = this.fstate[s.file];
    if (!st?.open || st.mode !== 'I-O') { this.ioError(s.file, '49', 'REWRITE'); return; }
    if (s.from) this.move(s.from, { k: 'ref', item: s.rec });
    if (!st.handle.rewrite(this.read(this.addrOfItem(s.rec)))) { this.ioError(s.file, '43', 'REWRITE'); return; }
    this.setStatus(s.file, '00');
  }

  // ------------------------------------------------------------------ INITIALIZE / CORRESPONDING
  initialize(ref, replacing) {
    const loc = this.addr(ref);
    const it = this.items[ref.item];
    const initElem = (eit, off) => {
      const l = { buf: loc.buf, off, len: eit.size, it: eit, rm: false };
      const catName = eit.cat === '9' ? 'NUMERIC' : eit.cat === 'E' ? 'NUMERIC-EDITED' : eit.cat === 'A' ? 'ALPHABETIC' : 'ALPHANUMERIC';
      if (replacing) {
        if (replacing[catName]) this.moveValue(l, this.val(replacing[catName]));
        return;
      }
      if (eit.cat === '9' || eit.cat === 'E') this.storeNumLoc(l, D.ZERO);
      else this.write(l, '');
    };
    if (loc.rm || it.cat !== 'G') return initElem(loc.rm ? { ...it, cat: 'X', size: loc.len } : it, loc.off);
    const walk = (gix, gOff) => {
      const g = this.items[gix];
      for (const c of g.children || []) {
        const ch = this.items[c];
        if (ch.redefines !== undefined || ch.name === 'FILLER') continue;
        for (let k = 0; k < (ch.occurs || 1); k++) {
          const off = gOff + (ch.off - g.off) + k * ch.size;
          if (ch.cat === 'G') walk(c, off); else initElem(ch, off);
        }
      }
    };
    walk(ref.item, loc.off);
  }

  moveCorr(src, dsts) {
    const sIt = this.items[src.item];
    for (const d of dsts) {
      const dIt = this.items[d.item];
      for (const sc of sIt.children || []) {
        const sChild = this.items[sc];
        if (sChild.name === 'FILLER' || sChild.occurs) continue;
        const dc = (dIt.children || []).find((x) => this.items[x].name === sChild.name);
        if (dc === undefined) continue;
        const sLoc = this.addr(src), dLoc = this.addr(d);
        const sRef = { k: 'ref', item: sc, subs: src.subs };
        const dRef = { k: 'ref', item: dc, subs: d.subs };
        if (sChild.cat === 'G' && this.items[dc].cat === 'G') this.moveCorr(sRef, [dRef]);
        else if (sChild.cat !== 'G' && this.items[dc].cat !== 'G') this.move(sRef, dRef);
        void sLoc; void dLoc;
      }
    }
  }

  // ------------------------------------------------------------------ STRING / UNSTRING / INSPECT
  stringStmt(s) {
    const loc = this.addr(s.into);
    const out = this.read(loc).split('');
    let ptr = s.pointer ? this.int(s.pointer) : 1;
    let overflow = ptr < 1 || ptr > loc.len;
    if (!overflow) {
      outer: for (const part of s.parts) {
        let txt = this.displayStr(part.src);
        if (part.delim !== 'SIZE') {
          const d = this.displayStr(part.delim);
          const i = txt.indexOf(d);
          if (i >= 0) txt = txt.slice(0, i);
        }
        for (const ch of txt) {
          if (ptr > loc.len) { overflow = true; break outer; }
          out[ptr - 1] = ch;
          ptr++;
        }
      }
    }
    this.write(loc, out.join(''));
    if (s.pointer) this.storeNumLoc(this.addr(s.pointer), new D.Dec(ptr, 0));
    this.execList(overflow ? s.overflow : s.notOverflow);
  }

  unstring(s) {
    const src = this.read(this.addr(s.src));
    let pos = s.pointer ? this.int(s.pointer) - 1 : 0;
    const delims = s.delims.map((d) => ({ all: d.all, s: this.displayStr(d.op) }));
    let tally = 0;
    let overflow = pos < 0 || pos >= src.length;
    if (!overflow) {
      for (const into of s.intos) {
        if (pos >= src.length) break;
        let best = -1, used = null;
        for (const d of delims) {
          const i = src.indexOf(d.s, pos);
          if (i >= 0 && (best < 0 || i < best)) { best = i; used = d; }
        }
        let field, next;
        if (best >= 0) {
          field = src.slice(pos, best);
          next = best + used.s.length;
          if (used.all) while (src.startsWith(used.s, next)) next += used.s.length;
        } else { field = src.slice(pos); next = src.length; }
        const dl = this.addr(into.ref);
        if (this.cat(dl) === '9') this.moveValue(dl, { t: 's', s: field.trim() || '0' });
        else this.moveValue(dl, { t: 's', s: field });
        if (into.delimIn) this.moveValue(this.addr(into.delimIn), { t: 's', s: used ? used.s : '' });
        if (into.countIn) this.storeNumLoc(this.addr(into.countIn), new D.Dec(field.length, 0));
        tally++;
        pos = next;
      }
      if (pos < src.length) overflow = true;
    }
    if (s.pointer) this.storeNumLoc(this.addr(s.pointer), new D.Dec(pos + 1, 0));
    if (s.tallying) this.storeNumLoc(this.addr(s.tallying), D.add(this.num(s.tallying), new D.Dec(tally, 0)));
    this.execList(overflow ? s.overflow : s.notOverflow);
  }

  region(str, o) {
    let start = 0, end = str.length;
    if (o.after) {
      const a = this.displayStr(o.after);
      const i = str.indexOf(a);
      if (i < 0) return [0, 0];
      start = i + a.length;
    }
    if (o.before) {
      const b = this.displayStr(o.before);
      const i = str.indexOf(b, start);
      if (i >= 0) end = i;
    }
    return [start, end];
  }

  inspect(s) {
    const loc = this.addr(s.ref);
    let str = this.read(loc);
    for (const t of s.tallying || []) {
      let count = 0;
      for (const f of t.fors) {
        const [a, b] = this.region(str, f);
        const seg = str.slice(a, b);
        if (f.kind === 'CHARACTERS') count += seg.length;
        else {
          const lit = this.displayStr(f.lit);
          if (!lit) continue;
          if (f.kind === 'ALL') { let i = 0; while ((i = seg.indexOf(lit, i)) >= 0) { count++; i += lit.length; } }
          else { let i = 0; while (seg.startsWith(lit, i)) { count++; i += lit.length; } }
        }
      }
      this.storeNumLoc(this.addr(t.cnt), D.add(this.num(t.cnt), new D.Dec(count, 0)));
    }
    for (const r of s.replacing || []) {
      const [a, b] = this.region(str, r);
      const to = this.displayStr(r.to);
      let seg = str.slice(a, b);
      if (r.kind === 'CHARACTERS') seg = fill(to, seg.length);
      else {
        const from = this.displayStr(r.from);
        const rep = to.padEnd(from.length, to[0] || ' ').slice(0, from.length);
        if (r.kind === 'ALL') seg = seg.split(from).join(rep);
        else if (r.kind === 'FIRST') { const i = seg.indexOf(from); if (i >= 0) seg = seg.slice(0, i) + rep + seg.slice(i + from.length); }
        else { let i = 0; while (seg.startsWith(from, i)) { seg = seg.slice(0, i) + rep + seg.slice(i + from.length); i += from.length; } }
      }
      str = str.slice(0, a) + seg + str.slice(b);
    }
    if (s.converting) {
      const c = s.converting;
      const from = this.displayStr(c.from), to = this.displayStr(c.to);
      const [a, b] = this.region(str, c);
      let seg = '';
      for (const ch of str.slice(a, b)) { const i = from.indexOf(ch); seg += i >= 0 ? (to[i] ?? ch) : ch; }
      str = str.slice(0, a) + seg + str.slice(b);
    }
    if (s.replacing || s.converting) this.write(loc, str);
  }

  // ------------------------------------------------------------------ SET / SEARCH / CALL
  set(s) {
    for (const r of s.refs) {
      const it = this.items[r.item];
      if (s.kind === 'TRUE') {
        if (it.level !== 88) throw new Abend('U4038', `SET ${it.name} TO TRUE - NOT A CONDITION NAME`);
        this.moveValue(this.addr(r), this.litValue(it.conds[0][0]));
      } else if (s.kind === 'FALSE') {
        throw new Abend('U4038', 'SET ... TO FALSE IS NOT SUPPORTED');
      } else if (s.kind === 'TO') {
        this.storeNumLoc(this.addr(r), this.num(s.val));
      } else {
        const d = this.num(s.val);
        this.storeNumLoc(this.addr(r), s.kind === 'UP' ? D.add(this.num(r), d) : D.sub(this.num(r), d));
      }
    }
  }

  search(s) {
    const tbl = this.items[s.table];
    const ixRef = { k: 'ref', item: s.index };
    const max = tbl.depending !== undefined ? this.int({ k: 'ref', item: tbl.depending }) : tbl.occurs;
    if (s.all) this.storeNumLoc(this.addr(ixRef), D.ONE);
    for (;;) {
      const i = this.int(ixRef);
      if (i < 1 || i > max) { this.execList(s.atEnd); return; }
      for (const w of s.whens) {
        if (this.cond(w.cond)) { this.execList(w.body); return; }
      }
      this.storeNumLoc(this.addr(ixRef), new D.Dec(i + 1, 0));
      if (s.varying) this.storeNumLoc(this.addr(s.varying), new D.Dec(i + 1, 0));
    }
  }

  callStmt(s) {
    const name = this.str(s.prog).trim().toUpperCase();
    if (name === 'CEE3ABD' || name === 'ILBOABN0') {
      const code = s.using[0] ? this.int(s.using[0].op) : 0;
      throw new Abend('U' + String(code).padStart(4, '0'), `PROGRAM ${this.p.id} REQUESTED AN ABEND`);
    }
    let inst = this.env.programs.get(name);
    if (!inst) {
      const prog = this.env.loadProgram(name);
      if (!prog) {
        if (s.onExc) { this.execList(s.onExc); return; }
        throw new Abend('S806', `MODULE ${name} NOT FOUND`);
      }
      inst = new CobolProgram(prog, this.env);
      this.env.programs.set(name, inst);
    }
    inst.p.using.forEach((lk, i) => {
      const u = s.using[i];
      if (!u || u.mode === 'OMIT') { inst.bind.delete(lk); return; }
      if (u.op.k === 'ref') {
        const loc = this.addr(u.op);
        if (u.mode === 'CONTENT') inst.bind.set(lk, { buf: Buffer.from(loc.buf.subarray(loc.off, loc.off + loc.len)), base: 0 });
        else inst.bind.set(lk, { buf: loc.buf, base: loc.off });
      } else {
        const txt = this.displayStr(u.op);
        const b = Buffer.alloc(Math.max(inst.items[lk].size, txt.length), 0x20);
        b.write(txt, 0, 'latin1');
        inst.bind.set(lk, { buf: b, base: 0 });
      }
    });
    inst.setReturnCode(0);
    const r = inst.call();
    this.setReturnCode(inst.returnCode());
    if (s.returning) this.storeNumLoc(this.addr(s.returning), new D.Dec(inst.returnCode(), 0));
    if (r === 'STOP') throw new StopRun();
    this.execList(s.notOnExc);
  }

  // ------------------------------------------------------------------ embedded SQL
  sqlItem(name) { const ix = this.byName.get(name); return ix === undefined ? null : ix; }

  setSqlca(code, msg = '', rows = 0) {
    const c = this.sqlItem('SQLCODE');
    if (c === null) return;
    this.storeNumLoc(this.addrOfItem(c), new D.Dec(code, 0));
    const st = this.sqlItem('SQLSTATE');
    if (st !== null) this.moveValue(this.addrOfItem(st), { t: 's', s: code === 0 ? '00000' : code === 100 ? '02000' : (this.lastState || '58004') });
    const ml = this.sqlItem('SQLERRML'), mc = this.sqlItem('SQLERRMC');
    if (mc !== null) this.moveValue(this.addrOfItem(mc), { t: 's', s: msg });
    if (ml !== null) this.storeNumLoc(this.addrOfItem(ml), new D.Dec(Math.min(70, msg.length), 0));
    const ed = this.sqlItem('SQLERRD');
    if (ed !== null) this.storeNumLoc(this.addr({ k: 'ref', item: ed, subs: [{ k: 'num', v: '3' }] }), new D.Dec(rows, 0));
  }

  isVarchar(it) { return it.cat === 'G' && (it.children || []).length === 2 && it.children.every((c) => this.items[c].level === 49); }

  hostIn(v) {
    if (v.ind && this.num(v.ind).v < 0n) return null;
    const it = this.items[v.ref.item];
    if (this.isVarchar(it)) {
      const [l, t] = it.children;
      const len = this.int({ k: 'ref', item: l, subs: v.ref.subs });
      return this.read(this.addr({ k: 'ref', item: t, subs: v.ref.subs })).slice(0, len);
    }
    const loc = this.addr(v.ref);
    if (this.cat(loc) === '9') return D.toNumber(this.num(v.ref));
    return this.read(loc).replace(/ +$/, '');
  }

  hostOut(v, value) {
    if (value === null || value === undefined) {
      if (!v.ind) return -305;
      this.storeNumLoc(this.addr(v.ind), new D.Dec(-1, 0));
      return 0;
    }
    if (v.ind) this.storeNumLoc(this.addr(v.ind), D.ZERO);
    const it = this.items[v.ref.item];
    if (this.isVarchar(it)) {
      const [l, t] = it.children;
      const s = String(value);
      const tl = this.addr({ k: 'ref', item: t, subs: v.ref.subs });
      this.moveValue(tl, { t: 's', s });
      this.storeNumLoc(this.addr({ k: 'ref', item: l, subs: v.ref.subs }), new D.Dec(Math.min(s.length, tl.len), 0));
      return 0;
    }
    const loc = this.addr(v.ref);
    const c = this.cat(loc);
    if (c === '9' || c === 'E') {
      const d = typeof value === 'number' ? D.fromNumber(value) : (D.parseDec(String(value).trim()) || D.ZERO);
      this.storeNumLoc(loc, d);
    } else this.moveValue(loc, { t: 's', s: String(value) });
    return 0;
  }

  sql(s) {
    const db = this.env.db;
    let code = 0, msg = '', rows = 0;
    this.lastState = null;
    try {
      switch (s.kind) {
        case 'SELECTINTO': {
          const r = db.execute(s.sql, s.ins.map((v) => this.hostIn(v)));
          if (!r.rows || !r.rows.length) code = 100;
          else if (r.rows.length > 1) { code = -811; msg = 'THE RESULT OF AN EMBEDDED SELECT IS MORE THAN ONE ROW'; this.lastState = '21000'; }
          else {
            rows = 1;
            s.outs.forEach((v, i) => { const c = this.hostOut(v, r.rows[0][i]); if (c) code = c; });
          }
          break;
        }
        case 'EXEC': {
          const r = db.execute(s.sql, s.ins.map((v) => this.hostIn(v)));
          rows = r.changes || 0;
          if (r.rows === null && r.changes === 0 && /^\s*(UPDATE|DELETE)/i.test(s.sql)) code = 100;
          break;
        }
        case 'OPEN': {
          const c = this.p.cursors[s.cursor];
          if (!c) { code = -504; msg = `CURSOR ${s.cursor} NOT DECLARED`; break; }
          if (this.cursorState[s.cursor]) { code = -502; msg = `CURSOR ${s.cursor} IS ALREADY OPEN`; break; }
          const r = db.execute(c.sql, c.ins.map((v) => this.hostIn(v)));
          this.cursorState[s.cursor] = { rows: r.rows || [], pos: 0 };
          break;
        }
        case 'FETCH': {
          const st = this.cursorState[s.cursor];
          if (!st) { code = -501; msg = `CURSOR ${s.cursor} IS NOT OPEN`; break; }
          if (st.pos >= st.rows.length) { code = 100; break; }
          const row = st.rows[st.pos++];
          rows = 1;
          s.outs.forEach((v, i) => { const c = this.hostOut(v, row[i]); if (c) code = c; });
          break;
        }
        case 'CLOSE': {
          if (!this.cursorState[s.cursor]) { code = -501; msg = `CURSOR ${s.cursor} IS NOT OPEN`; break; }
          delete this.cursorState[s.cursor];
          break;
        }
      }
    } catch (e) {
      if (e.sqlcode === undefined) throw e;
      code = e.sqlcode; msg = e.message; this.lastState = e.sqlstate;
    }
    this.setSqlca(code, msg, rows);
    if (code < 0 && s.whenever.err) throw new GoTo(this.procRange(s.whenever.err)[0]);
    if (code === 100 && s.whenever.nf) throw new GoTo(this.procRange(s.whenever.nf)[0]);
  }
}
