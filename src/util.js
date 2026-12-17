// Shared helpers: abends, dates, padding, dataset-name validation.

export const SYSNAME = 'MF01';
export const VOLSER = 'MFV001';

/** A program or system abend. code is like 'S0C7' or 'U4038'. */
export class Abend extends Error {
  constructor(code, reason = '') {
    super(`ABEND ${code}${reason ? ' - ' + reason : ''}`);
    this.code = code;
    this.reason = reason;
  }
}

export const pad = (s, n, ch = ' ') => {
  s = String(s ?? '');
  return s.length >= n ? s.slice(0, n) : s + ch.repeat(n - s.length);
};
export const lpad = (s, n, ch = ' ') => {
  s = String(s ?? '');
  return s.length >= n ? s.slice(s.length - n) : ch.repeat(n - s.length) + s;
};
export const z2 = (n) => String(n).padStart(2, '0');

const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

export function hhmmss(d = new Date(), sep = '.') {
  return [z2(d.getHours()), z2(d.getMinutes()), z2(d.getSeconds())].join(sep);
}
export function ymd(d = new Date(), sep = '/') {
  return [d.getFullYear(), z2(d.getMonth() + 1), z2(d.getDate())].join(sep);
}
export function julian(d = new Date()) {
  const start = new Date(d.getFullYear(), 0, 0);
  const day = Math.floor((d - start) / 86400000);
  return String(d.getFullYear()).slice(2) + '.' + String(day).padStart(3, '0');
}
export function longDate(d = new Date()) {
  return `${DAYS[d.getDay()]}, ${z2(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
export function dayName(d = new Date()) { return DAYS[d.getDay()]; }

const QUAL = /^[A-Z#@$][A-Z0-9#@$-]{0,7}$/;
/** Validate a fully qualified dataset name (no member). */
export function validDsn(dsn) {
  if (!dsn || dsn.length > 44) return false;
  return dsn.split('.').every((q) => QUAL.test(q));
}
export function validMember(m) {
  return /^[A-Z#@$][A-Z0-9#@$]{0,7}$/.test(m);
}
/** Split "A.B.C(MEM)" into { dsn, member }. Accepts quotes. */
export function parseDsn(text) {
  let s = String(text || '').trim().toUpperCase();
  if (s.startsWith("'") && s.endsWith("'") && s.length > 1) s = s.slice(1, -1);
  const m = /^([^()]+)(?:\(([^()]*)\))?$/.exec(s);
  if (!m) return { dsn: s, member: null };
  return { dsn: m[1].trim(), member: m[2] ? m[2].trim() : null };
}
/** TSO naming: unquoted names get the user's prefix. */
export function tsoName(text, prefix) {
  const t = String(text || '').trim();
  if (t.startsWith("'")) return parseDsn(t);
  const p = parseDsn(t);
  if (prefix) p.dsn = prefix + '.' + p.dsn;
  return p;
}
/** ISPF style dataset pattern: *, %, ** wildcards; a bare prefix lists everything below it. */
export function dsnPattern(pattern) {
  let p = String(pattern || '').trim().toUpperCase().replace(/^'|'$/g, '');
  if (!p) return () => true;
  if (!/[*%]/.test(p)) p = p + '.**';
  const quals = p.split('.');
  const parts = quals.map((q) => {
    if (q === '**') return '(?:[^.]+(?:\\.[^.]+)*)?';
    return q.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^.]*').replace(/%/g, '[^.]');
  });
  let src = '';
  parts.forEach((part, i) => {
    if (i === 0) src = part;
    else if (quals[i] === '**') src += '(?:\\.' + part.replace(/\?$/, '') + ')?';
    else src += '\\.' + part;
  });
  const re = new RegExp('^' + src + '$');
  return (dsn) => re.test(dsn);
}

/** Make a string printable for the 3270 screen. */
export function printable(s) {
  return String(s).replace(/[\x00-\x1f\x7f-\x9f\xff]/g, ' ');
}

export function splitTopLevel(s, sep = ',') {
  const out = [];
  let depth = 0, q = false, cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") q = !q;
    if (!q) {
      if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (c === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    }
    cur += c;
  }
  if (cur !== '' || out.length) out.push(cur);
  return out;
}
