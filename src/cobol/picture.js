// PICTURE clause analysis, zoned decimal storage and numeric editing.
import { Dec, rescale, abs, isZero, parseDec, ZERO } from './decimal.js';
import { Abend } from '../util.js';

export function expandPic(pic) {
  return pic.toUpperCase().replace(/(.)\((\d+)\)/g, (_, c, n) => c.repeat(Number(n)));
}

/**
 * Analyse a picture string.
 * cat: 'X' alphanumeric, 'A' alphabetic, '9' numeric, 'E' numeric edited
 */
export function analyzePic(raw) {
  const e = expandPic(raw);
  if (/^[S9VP]+$/.test(e)) {
    const v = e.indexOf('V');
    const nines = (e.match(/9/g) || []).length;
    const scale = v >= 0 ? (e.slice(v).match(/9/g) || []).length : 0;
    return { cat: '9', size: nines, digits: nines, scale, signed: e.startsWith('S'), pic: e };
  }
  if (/^[XA9]+$/.test(e)) {
    return { cat: /^A+$/.test(e) ? 'A' : 'X', size: e.length, pic: e };
  }
  if (/^[XA90B/]+$/.test(e) && /[XA]/.test(e)) {
    return { cat: 'X', size: e.length, pic: e, edited: true };
  }
  // numeric edited
  const toks = tokenizeEdit(e);
  let intPos = 0, fracPos = 0, after = false;
  const fl = floatingSymbol(toks);
  let flSeen = false;
  for (const t of toks) {
    if (t === '.' || t === 'V') { after = true; continue; }
    let digit = t === '9' || t === 'Z' || t === '*';
    if (fl && t === fl) { if (flSeen) digit = true; flSeen = true; }
    if (digit) { if (after) fracPos++; else intPos++; }
  }
  const size = e.replace(/V/g, '').length;
  return { cat: 'E', size, digits: intPos + fracPos, scale: fracPos, signed: /[+\-]|CR|DB/.test(e), pic: e };
}

function tokenizeEdit(e) {
  const toks = [];
  for (let i = 0; i < e.length; i++) {
    if (e.startsWith('CR', i) || e.startsWith('DB', i)) { toks.push(e.slice(i, i + 2)); i++; }
    else toks.push(e[i]);
  }
  return toks;
}

function floatingSymbol(toks) {
  for (const s of ['$', '+', '-']) {
    if (toks.filter((t) => t === s).length >= 2) return s;
  }
  return null;
}

/** Format a decimal value according to an edited picture. */
export function editNumber(pic, d, bwz = false) {
  const toks = tokenizeEdit(pic);
  const info = analyzePic(pic);
  const fl = floatingSymbol(toks);
  const negative = d.v < 0n;
  const r = rescale(abs(d), info.scale);
  const total = info.digits;
  let digits = r.v.toString().padStart(total, '0');
  digits = digits.slice(digits.length - total);
  const zero = /^0*$/.test(digits);
  if (bwz && zero) return ' '.repeat(info.size);
  const hasStar = toks.includes('*');
  const fill = hasStar ? '*' : ' ';
  const out = [];
  const floatIdx = [];
  let di = 0, sig = false, flSeen = false, after = false;
  const allZ = !toks.includes('9');
  for (const t of toks) {
    if (fl && t === fl) {
      floatIdx.push(out.length);
      if (!flSeen) { flSeen = true; out.push(' '); continue; }
      const c = digits[di++];
      if (c !== '0' || sig) { out.push(c); sig = true; } else out.push(' ');
      continue;
    }
    switch (t) {
      case '9': out.push(digits[di++]); sig = true; break;
      case 'Z': case '*': {
        const c = digits[di++];
        if (c !== '0' || sig) { out.push(c); sig = true; } else out.push(t === '*' ? '*' : ' ');
        break;
      }
      case '.':
        after = true;
        if (sig || !zero) { out.push('.'); sig = true; } else out.push(fill);
        break;
      case 'V': after = true; break;
      case ',': case 'B': case '0': case '/':
        if (fl && floatIdx.length && !sig && !after) floatIdx.push(out.length);
        out.push(sig ? (t === 'B' ? ' ' : t) : fill);
        break;
      case '+': out.push(negative && !zero ? '-' : '+'); break;
      case '-': out.push(negative && !zero ? '-' : ' '); break;
      case 'CR': case 'DB': out.push(negative && !zero ? t : '  '); break;
      case '$': out.push('$'); break;
      default: out.push(t);
    }
  }
  if (fl) {
    const span = floatIdx;
    let place = span[span.length - 1];
    for (let k = 0; k < span.length; k++) {
      if (out[span[k]] !== ' ') { place = span[Math.max(0, k - 1)]; break; }
    }
    // if the first significant char is outside the float span, put the symbol at the last span slot
    if (span.every((i) => out[i] === ' ')) place = span[span.length - 1];
    const sym = fl === '$' ? '$' : fl === '+' ? (negative && !zero ? '-' : '+') : (negative && !zero ? '-' : ' ');
    out[place] = sym;
  }
  let s = out.join('');
  if (allZ && zero && !hasStar && !fl) s = ' '.repeat(info.size);
  return s;
}

/** Parse the numeric value out of an edited string (de-editing). */
export function deEdit(s) {
  const negative = /-|CR|DB/.test(s);
  const clean = s.replace(/[^0-9.]/g, '');
  const d = parseDec(clean || '0') || ZERO;
  return negative ? new Dec(-d.v, d.s) : d;
}

const POS_OVER = '{ABCDEFGHI';
const NEG_OVER = '}JKLMNOPQR';

/** Encode a decimal into zoned decimal display storage. */
export function encodeZoned(d, f) {
  const r = rescale(d, f.scale);
  let v = r.v;
  let negative = v < 0n;
  if (negative) v = -v;
  if (!f.signed) negative = false;
  let s = v.toString().padStart(f.digits, '0');
  s = s.slice(s.length - f.digits);
  if (s === '' ) return f.signSep ? '+' : '';
  if (/^0+$/.test(s)) negative = false;
  if (f.signed) {
    if (f.signSep) return f.signLead ? (negative ? '-' : '+') + s : s + (negative ? '-' : '+');
    if (f.signLead) return (negative ? NEG_OVER[Number(s[0])] : s[0]) + s.slice(1);
    if (negative) s = s.slice(0, -1) + NEG_OVER[Number(s[s.length - 1])];
  }
  return s;
}

/** Decode zoned decimal storage. Invalid data raises S0C7 like the real hardware. */
export function decodeZoned(str, f, name = '') {
  let s = str, negative = false;
  if (f.signSep) {
    const sc = f.signLead ? s[0] : s[s.length - 1];
    s = f.signLead ? s.slice(1) : s.slice(0, -1);
    if (sc === '-') negative = true;
    else if (sc !== '+' && sc !== ' ') throw dataException(name, str);
  } else if (s.length) {
    const idx = f.signLead ? 0 : s.length - 1;
    const c = s[idx];
    let p = POS_OVER.indexOf(c), n = NEG_OVER.indexOf(c);
    if (p >= 0 || n >= 0) {
      if (n >= 0) negative = true;
      s = s.slice(0, idx) + String(p >= 0 ? p : n) + s.slice(idx + 1);
    }
  }
  if (!/^\d*$/.test(s)) throw dataException(name, str);
  const v = s ? BigInt(s) : 0n;
  return new Dec(negative ? -v : v, f.scale);
}

export function isValidZoned(str, f) {
  try { decodeZoned(str, f); return true; } catch { return false; }
}

function dataException(name, str) {
  const hex = Buffer.from(str, 'latin1').toString('hex').toUpperCase();
  return new Abend('S0C7', `DATA EXCEPTION${name ? ' IN ' + name : ''} - CONTENTS X'${hex}'`);
}

export { isZero };
