// JCL statement parser: records -> logical statements with parsed operands and instream data.
import { splitTopLevel } from '../util.js';

export class JclError extends Error {
  constructor(id, msg, stmt) { super(`${id} ${msg}`); this.id = id; this.stmt = stmt; }
}

const JES2_CONTROL = /^\/\*(JOBPARM|ROUTE|PRIORITY|XEQ|NOTIFY|OUTPUT|MESSAGE|SETUP|SIGNON|SIGNOFF|NETACCT|XMIT)\b/;
const OPS = new Set(['JOB', 'EXEC', 'DD', 'PROC', 'PEND', 'SET', 'IF', 'ELSE', 'ENDIF', 'JCLLIB', 'INCLUDE', 'OUTPUT', 'CNTL', 'ENDCNTL', 'JOBGROUP', 'XMIT', 'COMMAND']);

/** Upper-case everything outside quoted strings. */
function upperOutsideQuotes(s) {
  let out = '', q = false;
  for (const c of s) { if (c === "'") q = !q; out += q ? c : c.toUpperCase(); }
  return out;
}

/** Return the operand field: text up to the first blank outside quotes / parentheses-quotes. */
function operandField(s) {
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") q = !q;
    else if (c === ' ' && !q) return s.slice(0, i);
  }
  return s;
}

/**
 * Split records into logical statements.
 * @param {string[]} records
 * @param {{origin?:string}} opts origin marks records from a procedure
 */
export function parseStatements(records, opts = {}) {
  const stmts = [];
  const errors = [];
  let i = 0;
  let cardNo = 0;
  while (i < records.length) {
    const rec = String(records[i]).replace(/\s+$/, '');
    const recNo = i;
    i++;
    cardNo++;
    if (rec.startsWith('//*')) { stmts.push({ op: 'COMMENT', text: rec, records: [rec] }); continue; }
    if (rec.startsWith('/*')) {
      if (JES2_CONTROL.test(rec)) { stmts.push({ op: 'JES2', text: rec, records: [rec] }); continue; }
      continue; // stray delimiter
    }
    if (!rec.startsWith('//')) {
      // data without a DD * : the system supplies //SYSIN DD *
      const data = [rec];
      while (i < records.length && !String(records[i]).startsWith('//') && !String(records[i]).startsWith('/*')) data.push(String(records[i++]));
      if (i < records.length && String(records[i]).startsWith('/*') && !JES2_CONTROL.test(records[i])) i++;
      stmts.push({ name: 'SYSIN', op: 'DD', params: { pos: ['*'], kw: {} }, records: ['//SYSIN    DD *     GENERATED STATEMENT'], instream: data, generated: true });
      continue;
    }
    const body = rec.slice(0, 72);
    if (body.trim() === '//') { stmts.push({ op: 'NULL', records: [rec] }); break; }
    let name = '';
    let rest = body.slice(2);
    if (rest[0] !== ' ') {
      const m = /^(\S+)/.exec(rest);
      name = m[1];
      rest = rest.slice(name.length);
    }
    rest = rest.replace(/^\s+/, '');
    const om = /^(\S+)/.exec(rest);
    if (!om) { errors.push(new JclError('IEFC605I', 'UNIDENTIFIED OPERATION FIELD', { line: recNo })); continue; }
    const op = om[1].toUpperCase();
    rest = rest.slice(om[1].length).replace(/^\s+/, '');
    const srcRecords = [rec];
    let operands;
    if (op === 'IF') {
      operands = rest;
      while (!/\bTHEN\b/i.test(operands) && i < records.length && String(records[i]).startsWith('// ')) {
        const r = String(records[i++]).replace(/\s+$/, '');
        srcRecords.push(r);
        operands += ' ' + r.slice(2).trim();
      }
    } else {
      operands = operandField(rest);
      // continuation: operand ends with a comma
      while (operands.endsWith(',') && i < records.length && /^\/\/\s/.test(String(records[i])) && !String(records[i]).startsWith('//*')) {
        const r = String(records[i++]).replace(/\s+$/, '');
        srcRecords.push(r);
        operands += operandField(r.slice(0, 72).slice(2).replace(/^\s+/, ''));
      }
      // continued quoted string (cols 71 + 16)
      while (/'[^']*$/.test(operands.replace(/''/g, '')) && i < records.length && /^\/\/\s/.test(String(records[i]))) {
        const r = String(records[i++]).replace(/\s+$/, '');
        srcRecords.push(r);
        operands += r.slice(15, 72);
        operands = operandField(operands);
      }
    }
    const stmt = { name: name.toUpperCase(), op, operands: op === 'IF' ? operands : upperOutsideQuotes(operands), records: srcRecords, line: recNo, card: cardNo };
    if (opts.origin) stmt.origin = opts.origin;
    if (!OPS.has(op)) {
      errors.push(new JclError('IEFC605I', `UNIDENTIFIED OPERATION FIELD`, stmt));
      stmt.op = 'BAD';
    }
    if (op === 'DD') {
      const p = parseOperands(stmt.operands);
      const isStar = p.pos[0] === '*' || p.pos[0] === 'DATA';
      if (isStar) {
        const dlm = typeof p.kw.DLM === 'string' ? p.kw.DLM : '/*';
        const isData = p.pos[0] === 'DATA' || p.kw.DLM;
        const data = [];
        while (i < records.length) {
          const r = String(records[i]);
          if (r.startsWith(dlm)) { i++; break; }
          if (!isData && r.startsWith('//')) break;
          data.push(r.replace(/\s+$/, ''));
          i++;
        }
        stmt.instream = data;
      }
    }
    stmts.push(stmt);
  }
  return { stmts, errors };
}

/** Parse a value: (A,B,(C)) -> nested arrays; 'X' -> string. */
export function parseValue(v) {
  v = v.trim();
  if (v.startsWith('(') && v.endsWith(')') && matchingParen(v, 0) === v.length - 1) {
    const inner = v.slice(1, -1);
    if (inner === '') return [];
    return splitTopLevel(inner).map(parseSub);
  }
  return unquote(v);
}

function parseSub(s) {
  s = s.trim();
  const eq = topLevelEq(s);
  if (eq > 0 && !s.startsWith("'") && !s.startsWith('(')) return { [s.slice(0, eq)]: parseValue(s.slice(eq + 1)) };
  return parseValue(s);
}

function matchingParen(s, i) {
  let d = 0, q = false;
  for (let j = i; j < s.length; j++) {
    if (s[j] === "'") q = !q;
    if (q) continue;
    if (s[j] === '(') d++;
    if (s[j] === ')') { d--; if (d === 0) return j; }
  }
  return -1;
}

function topLevelEq(s) {
  let d = 0, q = false;
  for (let j = 0; j < s.length; j++) {
    const c = s[j];
    if (c === "'") q = !q;
    if (q) continue;
    if (c === '(') d++;
    else if (c === ')') d--;
    else if (c === '=' && d === 0) return j;
  }
  return -1;
}

export function unquote(v) {
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

/** Parse an operand field into { pos: [...], kw: {KEY: value} }. Keys keep qualifiers like PARM.STEP. */
export function parseOperands(text) {
  const out = { pos: [], kw: {} };
  if (!text) return out;
  for (const part of splitTopLevel(text)) {
    const p = part.trim();
    if (!p) { out.pos.push(''); continue; }
    const eq = topLevelEq(p);
    if (eq > 0 && /^[A-Z0-9.#@$]+$/i.test(p.slice(0, eq))) out.kw[p.slice(0, eq).toUpperCase()] = parseValue(p.slice(eq + 1));
    else out.pos.push(parseValue(p));
  }
  return out;
}

/** First element of a possibly-list value. */
export const first = (v) => (Array.isArray(v) ? v[0] : v);

/** Flatten DCB-style lists [{RECFM:'FB'},{LRECL:'80'}] into an object. */
export function subParams(v) {
  const o = {};
  if (!Array.isArray(v)) return o;
  for (const x of v) if (x && typeof x === 'object' && !Array.isArray(x)) Object.assign(o, x);
  return o;
}

/** Substitute &SYMBOLS in text. &&NAME (temporary dataset) is left alone. */
export function substitute(text, symbols) {
  return text.replace(/(&&?)([A-Z#@$][A-Z0-9#@$]{0,7})(\.?)/gi, (m, amp, name, dot) => {
    if (amp === '&&') return m;
    const key = name.toUpperCase();
    if (Object.prototype.hasOwnProperty.call(symbols, key)) return symbols[key];
    return m;
  });
}

// ------------------------------------------------------------------ IF/THEN expressions
/**
 * Evaluate a JCL IF expression. lookup(step, procstep, keyword) returns
 * { rc, abend: bool, abendcc: string, run: bool } for a step, or the job-level summary.
 */
export function evalIf(expr, lookup) {
  const src = expr.replace(/\bTHEN\s*$/i, '').trim();
  const toks = [];
  const re = /\s*(\(|\)|<=|>=|¬=|\^=|~=|=|<|>|&|\||¬|~|[A-Z0-9#@$.]+)\s*/giy;
  let m;
  while (re.lastIndex < src.length && (m = re.exec(src))) toks.push(m[1].toUpperCase());
  let p = 0;
  const peek = () => toks[p];
  const next = () => toks[p++];
  const OPMAP = { GT: '>', GE: '>=', LT: '<', LE: '<=', EQ: '=', NE: '<>', NG: '<=', NL: '>=', '¬=': '<>', '^=': '<>', '~=': '<>' };
  const NOTRUN = Symbol('notrun');
  function value(t) {
    const parts = t.split('.');
    const kw = parts.pop();
    const ref = lookup(parts[0] || null, parts[1] || null);
    // a reference to a step that did not run makes the comparison false
    if (parts.length && !ref.run && kw !== 'RUN') return NOTRUN;
    if (kw === 'RC') return ref.rc;
    if (kw === 'ABEND') return ref.abend;
    if (kw === 'RUN') return ref.run;
    if (kw === 'ABENDCC') return ref.abendcc;
    if (kw === 'TRUE') return true;
    if (kw === 'FALSE') return false;
    if (/^\d+$/.test(t)) return Number(t);
    if (/^[SU][0-9A-F]{3,4}$/.test(t)) return t;
    return t;
  }
  function primary() {
    const t = next();
    if (t === '(') { const v = or(); next(); return v; }
    if (t === 'NOT' || t === '¬' || t === '~') return !primary();
    let left = value(t);
    let op = peek();
    if (op && (OPMAP[op] || ['=', '<', '>', '<=', '>='].includes(op))) {
      next();
      op = OPMAP[op] || op;
      const right = value(next());
      if (left === NOTRUN || right === NOTRUN) return false;
      switch (op) {
        case '=': return left === right || String(left) === String(right);
        case '<>': return !(left === right || String(left) === String(right));
        case '<': return left < right;
        case '>': return left > right;
        case '<=': return left <= right;
        case '>=': return left >= right;
      }
    }
    if (left === NOTRUN) return false;
    if (typeof left === 'number') return left !== 0;
    return !!left;
  }
  function and() { let v = primary(); while (peek() === 'AND' || peek() === '&') { next(); const r = primary(); v = v && r; } return v; }
  function or() { let v = and(); while (peek() === 'OR' || peek() === '|') { next(); const r = and(); v = v || r; } return v; }
  return or();
}
