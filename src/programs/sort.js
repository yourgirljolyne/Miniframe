// SORT: SORT/MERGE FIELDS, OPTION COPY, INCLUDE/OMIT COND, INREC/OUTREC (FIELDS/BUILD/OVERLAY), SUM.
import { splitTopLevel, hhmmss } from '../util.js';
import { decodeZoned } from '../cobol/picture.js';

export class SortError extends Error {}

function joinStatements(lines) {
  const stmts = [];
  let cur = '';
  for (const raw of lines) {
    const l = raw.slice(0, 71).replace(/\s+$/, '');
    if (!l.trim() || l.trimStart().startsWith('*')) continue;
    if (cur) { cur += l.trim(); }
    else cur = l.replace(/^\s+/, '');
    // continuation: operand ends with a comma
    const opnd = operandPart(cur);
    if (!opnd.endsWith(',')) { stmts.push(cur); cur = ''; }
  }
  if (cur) stmts.push(cur);
  return stmts;
}

function operandPart(s) {
  let q = false;
  let started = false;
  let i = 0;
  // skip verb
  const m = /^\S+\s+/.exec(s);
  if (m) i = m[0].length;
  for (let j = i; j < s.length; j++) {
    if (s[j] === "'") q = !q;
    if (s[j] !== ' ') started = true;
    if (s[j] === ' ' && !q && started) return s.slice(i, j);
  }
  return s.slice(i);
}

function parseParams(s) {
  const o = {};
  for (const p of splitTopLevel(s)) {
    const eq = p.indexOf('=');
    if (eq > 0) o[p.slice(0, eq).toUpperCase().trim()] = p.slice(eq + 1).trim();
    else o[p.toUpperCase().trim()] = true;
  }
  return o;
}

const strip = (v) => (typeof v === 'string' && v.startsWith('(') && v.endsWith(')') ? v.slice(1, -1) : v);

function literal(tok) {
  let m;
  if ((m = /^C'(.*)'$/is.exec(tok))) return { s: m[1].replace(/''/g, "'") };
  if ((m = /^X'([0-9A-F]*)'$/i.exec(tok))) return { s: Buffer.from(m[1], 'hex').toString('latin1') };
  if ((m = /^([+-]?\d+)$/.exec(tok))) return { n: Number(m[1]) };
  return null;
}

function fieldValue(rec, pos, len, fmt) {
  const raw = rec.slice(pos - 1, pos - 1 + len).padEnd(len, ' ');
  if (fmt === 'ZD' || fmt === 'PD' || fmt === 'FS' || fmt === 'UFF' || fmt === 'SFF') {
    try {
      const d = decodeZoned(raw.replace(/ /g, '0'), { digits: len, scale: 0, signed: true });
      return Number(d.v);
    } catch {
      const n = Number(raw.trim().replace(/[^0-9.+-]/g, ''));
      return Number.isFinite(n) ? n : 0;
    }
  }
  return raw;
}

function parseKeys(spec, format) {
  const parts = splitTopLevel(strip(spec)).map((x) => x.trim());
  const keys = [];
  let i = 0;
  while (i < parts.length) {
    const pos = Number(parts[i]), len = Number(parts[i + 1]);
    if (!pos || !len) throw new SortError('ICE007A 0 SYNTAX ERROR IN SORT FIELDS');
    let fmt = format || 'CH', ord = 'A';
    if (/^[AD]$/i.test(parts[i + 2])) { ord = parts[i + 2].toUpperCase(); i += 3; }
    else { fmt = (parts[i + 2] || 'CH').toUpperCase(); ord = (parts[i + 3] || 'A').toUpperCase(); i += 4; }
    keys.push({ pos, len, fmt: fmt === 'BI' ? 'CH' : fmt, ord });
  }
  return keys;
}

function parseCond(spec, format) {
  const parts = splitTopLevel(strip(spec)).map((x) => x.trim());
  const terms = [];
  let i = 0;
  while (i < parts.length) {
    const t = { pos: Number(parts[i]), len: Number(parts[i + 1]) };
    if (!t.pos || !t.len) throw new SortError('ICE007A 0 SYNTAX ERROR IN COND');
    i += 2;
    if (/^(EQ|NE|GT|GE|LT|LE|SS)$/i.test(parts[i])) t.fmt = format || 'CH';
    else t.fmt = (parts[i++] || 'CH').toUpperCase();
    t.op = (parts[i++] || '').toUpperCase();
    const v = parts[i++];
    const lit = literal(v);
    if (lit) t.lit = lit;
    else {
      // field to field comparison p2,l2[,f2]
      t.pos2 = Number(v); t.len2 = Number(parts[i++]);
      if (/^[A-Z]{2,3}$/i.test(parts[i] || '')) t.fmt2 = parts[i++].toUpperCase();
    }
    terms.push(t);
    const conj = (parts[i] || '').toUpperCase();
    if (conj === 'AND' || conj === '&') { terms.push('AND'); i++; }
    else if (conj === 'OR' || conj === '|') { terms.push('OR'); i++; }
  }
  return terms;
}

function evalTerm(rec, t) {
  let a = fieldValue(rec, t.pos, t.len, t.fmt);
  let b;
  if (t.lit) {
    if (t.op === 'SS') return rec.slice(t.pos - 1, t.pos - 1 + t.len).includes(t.lit.s ?? String(t.lit.n));
    if (typeof a === 'number') b = t.lit.n ?? Number(t.lit.s);
    else { b = t.lit.s ?? String(t.lit.n); b = b.padEnd(t.len, ' ').slice(0, t.len); }
  } else b = fieldValue(rec, t.pos2, t.len2, t.fmt2 || t.fmt);
  if (typeof a === 'string' && typeof b === 'string') { const n = Math.max(a.length, b.length); a = a.padEnd(n); b = b.padEnd(n); }
  switch (t.op) {
    case 'EQ': return a === b;
    case 'NE': return a !== b;
    case 'GT': return a > b;
    case 'GE': return a >= b;
    case 'LT': return a < b;
    case 'LE': return a <= b;
  }
  throw new SortError(`ICE114A 0 INVALID COMPARISON OPERATOR ${t.op}`);
}

function evalCond(rec, terms) {
  // AND binds tighter than OR
  let result = false, cur = true, first = true;
  for (const t of terms) {
    if (t === 'AND') continue;
    if (t === 'OR') { result = result || cur; cur = true; first = true; continue; }
    cur = (first ? true : cur) && evalTerm(rec, t);
    first = false;
  }
  return result || cur;
}

function parseBuild(spec) {
  const items = [];
  for (let p of splitTopLevel(strip(spec)).map((x) => x.trim())) {
    let col = null;
    const cm = /^(\d+):(.*)$/.exec(p);
    if (cm) { col = Number(cm[1]); p = cm[2]; }
    let m;
    if ((m = /^(\d*)X$/i.exec(p))) items.push({ col, lit: ' '.repeat(Number(m[1] || 1)) });
    else if ((m = /^(\d*)C'(.*)'$/i.exec(p))) items.push({ col, lit: m[2].replace(/''/g, "'").repeat(Number(m[1] || 1)) });
    else if ((m = /^(\d*)X'([0-9A-F]*)'$/i.exec(p))) items.push({ col, lit: Buffer.from(m[2], 'hex').toString('latin1').repeat(Number(m[1] || 1)) });
    else if (/^\d+$/.test(p)) items.push({ col, pos: Number(p) });
    else throw new SortError(`ICE111A 0 REFORMATTING FIELD ERROR ${p}`);
  }
  // merge "p,l" pairs
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.pos !== undefined) {
      const next = items[i + 1];
      if (next && next.pos !== undefined && next.col === null) { out.push({ col: it.col, pos: it.pos, len: next.pos }); i++; }
      else out.push({ col: it.col, pos: it.pos, len: null });
    } else out.push(it);
  }
  return out;
}

function applyBuild(rec, items, base = null) {
  let o = base === null ? '' : base;
  for (const it of items) {
    const piece = it.lit !== undefined ? it.lit : it.len ? rec.slice(it.pos - 1, it.pos - 1 + it.len).padEnd(it.len, ' ') : rec.slice(it.pos - 1);
    if (base !== null) {
      const col = it.col || o.length + 1;
      o = o.padEnd(col - 1, ' ').slice(0, col - 1) + piece + o.slice(col - 1 + piece.length);
    } else {
      if (it.col) o = o.padEnd(it.col - 1, ' ').slice(0, it.col - 1);
      o += piece;
    }
  }
  return o;
}

function parseSum(spec, format) {
  const parts = splitTopLevel(strip(spec)).map((x) => x.trim());
  const out = [];
  for (let i = 0; i < parts.length;) {
    const pos = Number(parts[i]), len = Number(parts[i + 1]);
    if (!pos || !len) throw new SortError('ICE007A 0 SYNTAX ERROR IN SUM FIELDS');
    let fmt = format || 'ZD';
    if (/^[A-Z]{2,3}$/i.test(parts[i + 2] || '')) { fmt = parts[i + 2].toUpperCase(); i += 3; } else i += 2;
    out.push({ pos, len, fmt });
  }
  return out;
}

export function sort(ctx) {
  const out = [];
  const control = ctx.read('SYSIN') || ctx.read('SORTCNTL') || [];
  const stmtsRaw = joinStatements(control);
  const d = new Date();
  out.push(` ICE143I 0 BLOCKSET     SORT  TECHNIQUE SELECTED`);
  out.push(` ICE000I 0 - CONTROL STATEMENTS FOR MINIFRAME SORT V1R1 - ${hhmmss(d, ':').slice(0, 5)} ON ${d.toDateString().toUpperCase()} -`);
  for (const s of stmtsRaw) out.push(`             ${s}`);
  const fail = (msg) => { out.push(` ${msg}`); out.push(' ICE052I 3 END OF SORT PROGRAM'); ctx.print('SYSOUT', out); return 16; };
  let keys = null, copy = false, include = null, omit = null, inrec = null, outrec = null, sum = null, merge = false;
  try {
    for (const s of stmtsRaw) {
      const m = /^(\S+)\s*(.*)$/.exec(s);
      const verb = m[1].toUpperCase();
      const p = parseParams(operandPart(s));
      switch (verb) {
        case 'SORT': case 'MERGE':
          if (verb === 'MERGE') merge = true;
          if (/^\(?COPY\)?$/i.test(p.FIELDS || '')) copy = true;
          else if (p.FIELDS) keys = parseKeys(p.FIELDS, p.FORMAT);
          else throw new SortError('ICE005A 0 STATEMENT DEFINER ERROR - FIELDS REQUIRED');
          break;
        case 'OPTION': if (p.COPY) copy = true; break;
        case 'INCLUDE': include = parseCond(p.COND, p.FORMAT); break;
        case 'OMIT': omit = parseCond(p.COND, p.FORMAT); break;
        case 'INREC': inrec = p.OVERLAY ? { overlay: parseBuild(p.OVERLAY) } : { build: parseBuild(p.BUILD || p.FIELDS) }; break;
        case 'OUTREC': outrec = p.OVERLAY ? { overlay: parseBuild(p.OVERLAY) } : { build: parseBuild(p.BUILD || p.FIELDS) }; break;
        case 'SUM':
          if (/^\(?NONE\)?$/i.test(p.FIELDS)) sum = 'NONE';
          else sum = parseSum(p.FIELDS, p.FORMAT);
          break;
        case 'RECORD': case 'END': case 'ALTSEQ': case 'MODS': case 'OUTFIL': break;
        default: throw new SortError(`ICE005A 0 STATEMENT DEFINER ERROR - ${verb}`);
      }
    }
  } catch (e) {
    if (e instanceof SortError) return fail(e.message);
    throw e;
  }
  if (!keys && !copy) return fail('ICE008A 0 NO SORT OR MERGE CONTROL STATEMENT');
  const inDd = merge ? [...Array(16).keys()].map((i) => `SORTIN${String(i + 1).padStart(2, '0')}`).filter((n) => ctx.has(n)) : ['SORTIN'];
  if (!inDd.length || !ctx.has(inDd[0])) return fail('ICE010A 0 NO SORTIN DD STATEMENT');
  if (!ctx.has('SORTOUT')) return fail('ICE056A 0 SORTOUT NOT DEFINED');
  let recs = inDd.flatMap((n) => ctx.read(n));
  const nIn = recs.length;
  try {
    if (include) recs = recs.filter((r) => evalCond(r, include));
    if (omit) recs = recs.filter((r) => !evalCond(r, omit));
    if (inrec) recs = recs.map((r) => (inrec.overlay ? applyBuild(r, inrec.overlay, r) : applyBuild(r, inrec.build)));
    if (keys && !copy) {
      recs = recs.map((r, i) => ({ r, i }));
      recs.sort((a, b) => {
        for (const k of keys) {
          const x = fieldValue(a.r, k.pos, k.len, k.fmt), y = fieldValue(b.r, k.pos, k.len, k.fmt);
          if (x < y) return k.ord === 'D' ? 1 : -1;
          if (x > y) return k.ord === 'D' ? -1 : 1;
        }
        return a.i - b.i;
      });
      recs = recs.map((x) => x.r);
      if (sum) {
        const merged = [];
        const keyOf = (r) => keys.map((k) => r.slice(k.pos - 1, k.pos - 1 + k.len)).join('\u0000');
        for (const r of recs) {
          const last = merged[merged.length - 1];
          if (last && keyOf(last) === keyOf(r)) {
            if (sum !== 'NONE') {
              let rec = merged[merged.length - 1];
              for (const f of sum) {
                const total = fieldValue(rec, f.pos, f.len, 'ZD') + fieldValue(r, f.pos, f.len, 'ZD');
                const txt = String(Math.abs(total)).padStart(f.len, '0').slice(-f.len);
                rec = rec.padEnd(f.pos - 1 + f.len).slice(0, f.pos - 1) + txt + rec.slice(f.pos - 1 + f.len);
              }
              merged[merged.length - 1] = rec;
            }
          } else merged.push(r);
        }
        recs = merged;
      }
    }
    if (outrec) recs = recs.map((r) => (outrec.overlay ? applyBuild(r, outrec.overlay, r) : applyBuild(r, outrec.build)));
  } catch (e) {
    if (e instanceof SortError) return fail(e.message);
    throw e;
  }
  ctx.write('SORTOUT', recs);
  out.push(` ICE054I 0 RECORDS - IN: ${nIn}, OUT: ${recs.length}`);
  out.push(` ICE052I 0 END OF SORT PROGRAM`);
  ctx.print('SYSOUT', out);
  return 0;
}
