// Moving bytes in and out of data sets: text (ASCII lines, CRLF) or binary (raw records).
import { CatalogError } from '../storage/catalog.js';
import { validDsn, validMember } from '../util.js';

/** Records -> bytes. Text mode uses CRLF line ends; binary pads fixed records to LRECL. */
export function encode(records, entry, mode = 'text') {
  if (mode === 'binary') {
    if (entry.recfm.startsWith('F') && entry.lrecl) return Buffer.from(records.map((r) => r.padEnd(entry.lrecl)).join(''), 'latin1');
    return Buffer.from(records.join('\n'), 'latin1');
  }
  return Buffer.from(records.map((r) => r + '\r\n').join(''), 'utf8');
}

/** Bytes -> records. */
export function decode(buf, entry, mode = 'text') {
  if (mode === 'binary') {
    const s = buf.toString('latin1');
    if (entry.recfm.startsWith('F') && entry.lrecl) {
      const out = [];
      for (let i = 0; i < s.length; i += entry.lrecl) out.push(s.slice(i, i + entry.lrecl));
      return out;
    }
    return s.split('\n');
  }
  let s = buf.toString('utf8');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  s = s.replace(/[^\x00-\xff]/g, '?').replace(/\t/g, '    ');
  // Any run of CRs before LF is part of the line end (ASCII-mode clients can turn CRLF into CR CR LF).
  const lines = s.replace(/\r+$/, "").split(/\r*\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * Write records to dsn or dsn(member), allocating the data set if needed.
 * Returns a short description for messages.
 */
export function store(cat, { dsn, member }, buf, { mode = 'text', recfm = 'FB', lrecl = 80, user, replace = true }) {
  if (!validDsn(dsn)) throw new CatalogError('INVALID', `INVALID DATA SET NAME ${dsn}`);
  if (member && !validMember(member)) throw new CatalogError('INVALID', `INVALID MEMBER NAME ${member}`);
  let e = cat.get(dsn);
  let created = false;
  if (!e) {
    e = cat.allocate(dsn, { dsorg: member ? 'PO' : 'PS', recfm, lrecl: recfm === 'U' ? 0 : Number(lrecl) || 80, owner: user });
    created = true;
  }
  if (e.dsorg === 'PO' && !member) throw new CatalogError('NOMEMBER', `${dsn} IS A LIBRARY - GIVE A MEMBER NAME`);
  if (e.dsorg === 'PS' && member) throw new CatalogError('NOTPDS', `${dsn} IS NOT A LIBRARY`);
  if (!replace && !created && (member ? cat.hasMember(dsn, member) : (cat.read(dsn).length > 0))) {
    throw new CatalogError('DUPLICATE', `${member ? `MEMBER ${member}` : dsn} ALREADY EXISTS - REPLACE NOT ALLOWED`);
  }
  const recs = decode(buf, e, mode);
  const long = e.recfm.startsWith('F') && e.lrecl ? recs.filter((r) => r.replace(/\s+$/, '').length > e.lrecl).length : 0;
  cat.write(dsn, member, recs, { user });
  return { records: recs.length, created, truncated: long, entry: e };
}

/** Read dsn or dsn(member) as bytes. */
export function fetchData(cat, { dsn, member }, mode = 'text') {
  const e = cat.must(dsn);
  const recs = cat.read(dsn, member);
  return { data: encode(recs, e, mode), records: recs.length, entry: e };
}
