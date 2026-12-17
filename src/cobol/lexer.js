// COBOL source preparation (fixed format, COPY expansion) and tokenizer.

export const SQLCA_COPYBOOK = [
  '       01  SQLCA.',
  '           05 SQLCAID     PIC X(8)  VALUE \'SQLCA\'.',
  '           05 SQLCABC     PIC S9(9) COMP VALUE 136.',
  '           05 SQLCODE     PIC S9(9) COMP VALUE 0.',
  '           05 SQLERRM.',
  '              49 SQLERRML PIC S9(4) COMP VALUE 0.',
  '              49 SQLERRMC PIC X(70) VALUE SPACES.',
  '           05 SQLERRP     PIC X(8)  VALUE SPACES.',
  '           05 SQLERRD     PIC S9(9) COMP OCCURS 6 TIMES.',
  '           05 SQLWARN.',
  '              10 SQLWARN0 PIC X VALUE SPACE.',
  '              10 SQLWARN1 PIC X VALUE SPACE.',
  '              10 SQLWARN2 PIC X VALUE SPACE.',
  '              10 SQLWARN3 PIC X VALUE SPACE.',
  '           05 SQLSTATE    PIC X(5)  VALUE \'00000\'.',
];

/**
 * Expand COPY statements and EXEC SQL INCLUDE.
 * lines: source records. getMember(name) returns lines or null.
 * Returns { lines: [{text, src}], errors: [] } where src is the original line number (1-based) for listings.
 */
export function preprocess(lines, getMember, depth = 0, origin = null) {
  const out = [];
  const errors = [];
  for (let i = 0; i < lines.length; i++) {
    const src = origin ?? i + 1;
    const line = String(lines[i]).replace(/\t/g, '    ');
    const ind = line[6];
    if (ind === '*' || ind === '/') { out.push({ text: line, src, copy: depth > 0 }); continue; }
    let area = line.slice(0, 72);
    // EXEC SQL INCLUDE may be spread over up to three lines
    if (/^.{7}\s*EXEC\s+SQL\s*$/i.test(area) || /^.{7}\s*EXEC\s+SQL\s+INCLUDE\s+\S+\s*$/i.test(area)) {
      let joined = area, k = i;
      while (k < i + 3 && k + 1 < lines.length && !/END-EXEC/i.test(joined)) { k++; joined += ' ' + String(lines[k]).slice(7, 72); }
      const mm = /^.{7}\s*EXEC\s+SQL\s+INCLUDE\s+([A-Z0-9#@$]+)\s+END-EXEC\s*\.?\s*$/i.exec(joined);
      if (mm) {
        for (let x = i; x < k; x++) out.push({ text: '      *' + String(lines[x]).slice(7), src: origin ?? x + 1, copy: depth > 0 });
        i = k;
        area = joined;
      }
    }
    const copy = /^(.{7}.*?)\bCOPY\s+([A-Z0-9#@$-]+|'[^']+'|"[^"]+")(?:\s+(?:OF|IN)\s+[A-Z0-9#@$-]+)?(?:\s+REPLACING\s+(.*?))?\s*\.\s*$/i.exec(area);
    const inc = /^(.{7}.*?)\bEXEC\s+SQL\s+INCLUDE\s+([A-Z0-9#@$]+)\s+END-EXEC\s*\.?\s*$/i.exec(area);
    const m = copy || inc;
    if (m && m[1].slice(7).trim() === '') {
      const name = m[2].replace(/['"]/g, '').toUpperCase();
      let body = inc && name === 'SQLCA' ? SQLCA_COPYBOOK : getMember(name);
      if (!body) {
        errors.push({ line: src, sev: 'S', msg: `Library member "${name}" was not found.  The statement was discarded.` });
        out.push({ text: '      *' + line.slice(7), src });
        continue;
      }
      if (depth > 8) { errors.push({ line: src, sev: 'S', msg: 'COPY nesting too deep.' }); continue; }
      out.push({ text: '      *' + line.slice(7), src, copyStmt: true });
      if (copy && copy[3]) body = applyReplacing(body, copy[3]);
      const sub = preprocess(body, getMember, depth + 1, src);
      errors.push(...sub.errors);
      for (const l of sub.lines) out.push({ ...l, copy: true });
      continue;
    }
    out.push({ text: line, src, copy: depth > 0 });
  }
  return { lines: out, errors };
}

function applyReplacing(body, spec) {
  const pairs = [];
  const re = /(==([^=]*)==|\S+)\s+BY\s+(==([^=]*)==|\S+)/gi;
  let m;
  while ((m = re.exec(spec))) pairs.push([m[2] ?? m[1], m[4] ?? m[3]]);
  return body.map((l) => {
    let s = l;
    for (const [a, b] of pairs) if (a.trim()) s = s.split(a.trim()).join(b.trim());
    return s;
  });
}

const WORD_CH = /[A-Za-z0-9\-_#@$]/;
const WORD_START = /[A-Za-z0-9_#@$]/;

/** Tokenize preprocessed source lines. */
export function tokenize(lines, errors) {
  const toks = [];
  let lit = null; // open literal across continuation
  let sql = null; // collecting EXEC SQL text
  let picNext = false;

  const push = (t) => { toks.push(t); };

  for (let li = 0; li < lines.length; li++) {
    const { text, src } = lines[li];
    const line = text.padEnd(72, ' ');
    const ind = line[6] || ' ';
    if (ind === '*' || ind === '/' || ind === 'D' || ind === 'd') continue;
    if (!' -'.includes(ind)) {
      errors.push({ line: src, sev: 'E', msg: `Invalid indicator "${ind}" in column 7. The line was treated as a comment.` });
      continue;
    }
    let code = line.slice(7, 72);
    let i = 0;
    if (ind === '-' && lit) {
      const q = code.indexOf(lit.q);
      if (q >= 0) i = q + 1;
    } else if (lit) {
      errors.push({ line: lit.line, sev: 'E', msg: 'Alphanumeric literal was not terminated.' });
      push({ t: 'S', v: lit.v, line: lit.line });
      lit = null;
    }
    if (sql) {
      const end = /\bEND-EXEC\b/i.exec(code);
      if (end) {
        sql.v += ' ' + code.slice(0, end.index);
        push(sql);
        sql = null;
        i = end.index + 8;
      } else { sql.v += ' ' + code; continue; }
    }
    while (i < code.length) {
      if (lit) {
        const close = findClose(code, i, lit.q);
        if (close < 0) { lit.v += code.slice(i); i = code.length; break; }
        lit.v += code.slice(i, close).split(lit.q + lit.q).join(lit.q);
        i = close + 1;
        push({ t: lit.hex ? 'X' : 'S', v: lit.hex ? hexDecode(lit.v) : lit.v, line: lit.line });
        lit = null;
        continue;
      }
      const c = code[i];
      if (c === ' ' || c === ',' || c === ';') { i++; continue; }
      if (picNext) {
        let j = i;
        while (j < code.length && code[j] !== ' ') j++;
        let p = code.slice(i, j);
        let period = false;
        if (p.endsWith('.')) { p = p.slice(0, -1); period = true; }
        push({ t: 'PIC', v: p.toUpperCase(), line: src });
        if (period) push({ t: 'P', v: '.', line: src });
        picNext = false;
        i = j;
        continue;
      }
      if (c === "'" || c === '"') {
        lit = { q: c, v: '', line: src };
        i++;
        continue;
      }
      if ((c === 'X' || c === 'x') && (code[i + 1] === "'" || code[i + 1] === '"')) {
        lit = { q: code[i + 1], v: '', line: src, hex: true };
        i += 2;
        continue;
      }
      if (c === '.') {
        if (/\d/.test(code[i + 1] || '')) {
          let j = i + 1;
          while (/\d/.test(code[j] || '')) j++;
          push({ t: 'N', v: '0' + code.slice(i, j), line: src });
          i = j;
          continue;
        }
        push({ t: 'P', v: '.', line: src });
        i++;
        continue;
      }
      if ((c === '+' || c === '-') && /\d/.test(code[i + 1] || '') && !isOperandEnd(toks[toks.length - 1], code[i - 1])) {
        const m = /^[+-]\d+(\.\d+)?/.exec(code.slice(i));
        push({ t: 'N', v: m[0], line: src });
        i += m[0].length;
        continue;
      }
      if (WORD_START.test(c)) {
        let j = i;
        while (j < code.length && WORD_CH.test(code[j])) j++;
        let w = code.slice(i, j);
        if (/^\d+$/.test(w) && code[j] === '.' && /\d/.test(code[j + 1] || '')) {
          let k = j + 1;
          while (/\d/.test(code[k] || '')) k++;
          push({ t: 'N', v: code.slice(i, k), line: src });
          i = k;
          continue;
        }
        i = j;
        if (/^\d+$/.test(w)) { push({ t: 'N', v: w, line: src }); continue; }
        const W = w.toUpperCase();
        if (W === 'SQL' && toks.length && toks[toks.length - 1].v === 'EXEC') {
          toks.pop();
          const rest = code.slice(i);
          const end = /\bEND-EXEC\b/i.exec(rest);
          if (end) {
            push({ t: 'SQL', v: rest.slice(0, end.index).trim(), line: src });
            i += end.index + 8;
          } else {
            sql = { t: 'SQL', v: rest, line: src };
            i = code.length;
          }
          continue;
        }
        push({ t: 'W', v: W, line: src });
        if (W === 'PIC' || W === 'PICTURE') {
          // optional IS
          const rest = code.slice(i).match(/^\s+IS\s+/i);
          if (rest) i += rest[0].length;
          picNext = true;
        }
        continue;
      }
      const two = code.slice(i, i + 2);
      if (['**', '>=', '<=', '<>'].includes(two)) { push({ t: 'P', v: two, line: src }); i += 2; continue; }
      if ('()+-*/=<>:&'.includes(c)) { push({ t: 'P', v: c, line: src }); i++; continue; }
      errors.push({ line: src, sev: 'E', msg: `Invalid character "${c}" found in source.` });
      i++;
    }
  }
  if (lit) push({ t: lit.hex ? 'X' : 'S', v: lit.v, line: lit.line });
  if (sql) {
    errors.push({ line: sql.line, sev: 'S', msg: 'EXEC SQL statement was not terminated by END-EXEC.' });
  }
  toks.push({ t: 'EOF', v: '', line: lines.length ? lines[lines.length - 1].src : 0 });
  return toks;
}

function isOperandEnd(prev, prevChar) {
  // "A -1" is subtraction when written with no space? We only treat as a signed literal when
  // the sign directly follows whitespace/open paren and the previous token is not an operand.
  if (!prev) return false;
  if (prevChar && prevChar !== ' ' && prevChar !== '(') return true;
  return prev.t === 'P' && prev.v === ')';
}

function findClose(code, i, q) {
  for (let j = i; j < code.length; j++) {
    if (code[j] === q) {
      if (code[j + 1] === q) { j++; continue; }
      return j;
    }
  }
  return -1;
}

function hexDecode(h) {
  const clean = h.replace(/\s/g, '');
  let s = '';
  for (let i = 0; i + 1 < clean.length; i += 2) s += String.fromCharCode(parseInt(clean.slice(i, i + 2), 16));
  return s;
}
