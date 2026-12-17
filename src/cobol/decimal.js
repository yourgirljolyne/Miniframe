// Exact fixed-point decimal arithmetic on BigInt: value = v / 10^s.
// COBOL arithmetic must never suffer binary floating point drift (1.15 * 100 = 115, not 114.99...).

export class Dec {
  constructor(v, s = 0) { this.v = BigInt(v); this.s = s; }
  toString() { return decToString(this); }
}

const P10 = [1n];
export function pow10(n) {
  while (P10.length <= n) P10.push(P10[P10.length - 1] * 10n);
  return P10[n];
}

export const ZERO = new Dec(0n, 0);
export const ONE = new Dec(1n, 0);

export function parseDec(str) {
  const m = /^\s*([+-])?(\d*)(?:\.(\d*))?\s*$/.exec(String(str));
  if (!m || (!m[2] && !m[3])) return null;
  const fp = m[3] || '';
  const v = BigInt((m[2] || '0') + fp);
  return new Dec(m[1] === '-' ? -v : v, fp.length);
}

export function fromNumber(n) {
  if (!Number.isFinite(n)) return ZERO;
  if (Number.isInteger(n) && Math.abs(n) < 2 ** 53) return new Dec(BigInt(n), 0);
  let s = n.toPrecision(17);
  if (/e/i.test(s)) s = Number(s).toFixed(18);
  const d = parseDec(s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''));
  return d || ZERO;
}

export function toNumber(d) { return Number(d.v) / Number(pow10(d.s)); }

export function decToString(d) {
  const neg = d.v < 0n;
  let digits = (neg ? -d.v : d.v).toString();
  if (d.s > 0) {
    digits = digits.padStart(d.s + 1, '0');
    digits = digits.slice(0, -d.s) + '.' + digits.slice(-d.s);
  }
  return (neg ? '-' : '') + digits;
}

function align(a, b) {
  if (a.s === b.s) return [a.v, b.v, a.s];
  if (a.s > b.s) return [a.v, b.v * pow10(a.s - b.s), a.s];
  return [a.v * pow10(b.s - a.s), b.v, b.s];
}

export const add = (a, b) => { const [x, y, s] = align(a, b); return new Dec(x + y, s); };
export const sub = (a, b) => { const [x, y, s] = align(a, b); return new Dec(x - y, s); };
export const mul = (a, b) => normalize(new Dec(a.v * b.v, a.s + b.s));
export const neg = (a) => new Dec(-a.v, a.s);
export const abs = (a) => (a.v < 0n ? neg(a) : a);
export const isZero = (a) => a.v === 0n;
export const sign = (a) => (a.v > 0n ? 1 : a.v < 0n ? -1 : 0);
export function cmp(a, b) { const [x, y] = align(a, b); return x < y ? -1 : x > y ? 1 : 0; }

export class DivideByZero extends Error {}

/** Division keeps plenty of fractional digits; the receiving field truncates or rounds. */
export function div(a, b, extra = 20) {
  if (b.v === 0n) throw new DivideByZero('divide by zero');
  const scale = Math.max(a.s, b.s) + extra;
  // (a.v/10^a.s) / (b.v/10^b.s) = a.v*10^(scale - a.s + b.s) / b.v  / 10^scale
  const num = a.v * pow10(scale - a.s + b.s);
  return normalize(new Dec(num / b.v, scale));
}

export function pow(a, b) {
  const bi = rescale(b, 0);
  if (cmp(bi, b) === 0 && bi.v >= 0n && bi.v < 1000n) {
    let r = ONE;
    for (let i = 0n; i < bi.v; i++) r = mul(r, a);
    return r;
  }
  if (cmp(bi, b) === 0 && bi.v < 0n && bi.v > -1000n) return div(ONE, pow(a, neg(bi)));
  return fromNumber(Math.pow(toNumber(a), toNumber(b)));
}

/** Drop trailing zero fraction digits (keeps numbers compact). */
export function normalize(d) {
  let { v, s } = d;
  while (s > 0 && v % 10n === 0n) { v /= 10n; s--; }
  return new Dec(v, s);
}

/** Change scale; truncates toward zero unless round (half away from zero). */
export function rescale(d, s, round = false) {
  if (s === d.s) return d;
  if (s > d.s) return new Dec(d.v * pow10(s - d.s), s);
  const f = pow10(d.s - s);
  let q = d.v / f;
  if (round) {
    const r = d.v % f;
    const twice = (r < 0n ? -r : r) * 2n;
    if (twice >= f) q += d.v < 0n ? -1n : 1n;
  }
  return new Dec(q, s);
}

/** Integer part as a BigInt (truncated). */
export const intPart = (d) => d.v / pow10(d.s);

/** Does the integer part fit into `digits` integer positions? */
export function fits(d, intDigits) {
  const ip = intPart(d);
  return (ip < 0n ? -ip : ip) < pow10(intDigits);
}

/** Keep only the low order `intDigits` integer digits (COBOL high order truncation). */
export function truncHigh(d, intDigits) {
  const m = pow10(intDigits + d.s);
  return new Dec(d.v % m, d.s);
}
